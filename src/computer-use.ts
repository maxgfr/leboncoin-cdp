/**
 * Computer-use mode: everything an agent needs to perform an account action on
 * Leboncoin by screenshots / clicks / typing in the user's OWN, already logged-in
 * browser, instead of CDP.
 *
 *   - `cu-sheet <slug> [--action <a>]` → annonces/<slug>/computer-use.md (+ JSON).
 *     publish (default): the deposit URL, the category-specific wizard with the
 *     annonce.md value for each control, absolute photo paths + the OS file-dialog recipe,
 *     the labels each step showed (form-map.json, if any), a resume block (handoff.json,
 *     if any) and the safety rules. edit / delete / renew / mark-sold / deactivate / reactivate: an ordered
 *     playbook (start URL, how to find the ad, the controls to click, the proof of
 *     success, the stop rule and the `record` command to run afterwards).
 *   - `open [<slug>] --real [--action <a>]` → open the target page in the user's own
 *     browser through the OS (`open -a <App>` / `xdg-open`): no CDP, no scraper profile.
 *   - `open [<slug>]` (advanced, CDP engine) → launch/reuse the scraper browser on a page
 *     and leave the window open; prints the CDP port so another driver can attach.
 *   - handoff.json → written by `publish` when a CDP run ends not-ok for a reason a
 *     human/agent can finish by hand in the same window (see HANDOFF_REASONS).
 *   - `record <slug> --url <ad url>` → write back what was done by computer use.
 *
 * Drivers for the user's own browser, in order: the Claude in Chrome extension (Chrome or
 * Brave; its own tab, refs, `file_upload` for photos), else desktop computer use (pixels) on
 * the window `open --real` opened. dev-browser (optional, never a dependency) only applies to
 * the CDP engine: it attaches with `dev-browser --connect <port>` to the scraper window. The
 * user's real browser exposes no CDP port.
 *
 * No config/browser/child_process import at module level: the browser and the OS
 * opener are reached through injectable deps so tests run with no browser and no
 * profile side effects.
 */
import fs from "node:fs";
import path from "node:path";
import type { CDPClient } from "./cdp";
import { logicalValue } from "./field-match";
import { logger } from "./logger";
import { type AnnonceState, listPhotoFiles, PHOTOS_DIRNAME, parseAnnonce, resolvePhotoPaths, updateAnnonce } from "./markdown";
import type { FillReport, PublishResult } from "./publish";
import { WIZARD_REAL_ESTATE as R, DPE_WARNING, RENT_QUESTION, estateAttributes, estateField, isRealEstateCategory, realEstateKind } from "./real-estate";
import { writeReadiness } from "./readiness";
import { shellArg, shellCommand } from "./shell";
import { type ButtonSelector, DEPOSIT, type LogicalFieldName, MANAGE } from "./selectors";
import type { Annonce, AnnonceStatus } from "./types";
import { type ValidationResult, validateAnnonce } from "./validate";

export { WIZARD_REAL_ESTATE, REAL_ESTATE_CATEGORIES, isRealEstateCategory } from "./real-estate";

export const HANDOFF_FILENAME = "handoff.json";
export const CU_SHEET_FILENAME = "computer-use.md";
const FORM_MAP_FILENAME = "form-map.json";

/** The deposit wizard's entry URL (the same one `publish`/`inspect` open). */
export const DEPOSIT_URL = DEPOSIT.startUrl;

/**
 * Publish outcomes a human/agent can finish by hand in the still-open window:
 * `incomplete` (--strict refused: required fields missing), `form-error` (--yes
 * stopped before the final step, the submit control was not found, or the site
 * rejected the form) and `not-published` (semi-auto timed out — the wizard got
 * stuck / stopped early, photos failed, or nobody submitted). Not handed off:
 * `login-required` (log in and re-run), and `diagnostic` / `dry-run`, which are
 * intentionally non-submitting.
 */
export const HANDOFF_REASONS = ["incomplete", "form-error", "not-published"] as const;

const CLAUDE_IN_CHROME_RULE =
  "Claude in Chrome: work in a new tab and close it at the end; never trigger a native alert/confirm dialog (it freezes the extension) — if one appears, ask the user to dismiss it.";

/**
 * The live deposit wizard's labels, as walked in the user's own browser (2026-11): three
 * steps, the last one being the review whose « Continuer » publishes.
 */
export const WIZARD = {
  step1: R.start,
  titleField: "Quel est le titre de l'annonce ?",
  suggestions: "Choisissez une catégorie suggérée",
  suggestion: "Choix N : catégorie <catégorie> dans la famille <famille>",
  otherCategory: "Choisissez",
  step2: "Dites-nous en plus sur votre article",
  photoZone: "Cliquez et déposez jusqu'à 20 photos",
  photoButton: "Importer",
  photosDone: "Vos photos",
  cover: "Couverture",
  year: "Année de fabrication",
  condition: "État *",
  next: "Continuer",
  step3: "Un dernier aperçu avant de publier votre annonce !",
  description: "Description de l'annonce *",
  sell: "Je vends",
  give: "Je donne",
  price: "Prix de vente souhaité",
  recommended: "Prix recommandé entre X € et Y €",
  similar: "Annonces similaires en vente",
  handover: "Remise du bien",
  address: "À quelle adresse se trouve le bien ? *",
  addressPlaceholder: "Adresse",
  geolocate: "Géolocaliser ma position",
  confirm: 'En cliquant sur "Continuer", je confirme l\'exactitude des informations…',
  quit: "Quitter",
  quitModal: "Vous voulez interrompre votre dépôt ?",
  saveDraft: "Enregistrer le brouillon",
  quitNoSave: "Quitter sans enregistrer",
} as const;

function safetyRules(estate: boolean) {
  const final = estate ? `« ${R.contact} », « ${R.confirm} »` : `« ${WIZARD.step3} », « Je confirme l'exactitude… »`;
  return [
    "Fill ONLY the values in this sheet (they come from annonce.md); never invent content — a missing value (the address, a required attribute) is asked to the user.",
    `Stop on the final step (${final}): its « Continuer » PUBLISHES — do NOT click the final « Continuer » / « Déposer mon annonce » unless the user explicitly gave the go-ahead.`,
    `To abort: « ${WIZARD.quit} » → « ${WIZARD.quitNoSave} » (« ${WIZARD.saveDraft} » only if the user wants a draft).`,
    "A DataDome captcha / « Vérification » page is solved by the human, never by the agent: pause and ask.",
    "Work in the user's own browser (`leboncoin open <slug> --real`), where they are already logged in: never type their password, never log in for them.",
    "Take a screenshot before every step and check it before moving on.",
    CLAUDE_IN_CHROME_RULE,
    "Advanced CDP engine only: dev-browser must stay attached to the scraper window (`dev-browser --connect <port>`): never let it launch its own browser (not logged in, automation flags).",
    "Once the ad is live, run `leboncoin record <slug> --url '<ad url>'` so annonce.md is updated.",
  ];
}
export const SAFETY_RULES = safetyRules(false);

/* ─────────────────────────────── handoff ─────────────────────────────── */

export interface HandoffField {
  /** Report name (title, zipcode…), attribute key, or the form's own label. */
  field: string;
  required: boolean;
  /** The annonce value to put in it (null = not in annonce.md — ask the user). */
  value: string | null;
  note?: string;
}

export interface Handoff {
  reason: string;
  error?: string;
  /** How the wizard ended (final / missing-required / stuck / no-next / …). */
  wizard_stop?: string;
  /** The last wizard step reached (1-based), if known. */
  step: { index: number; title: string } | null;
  missing: HandoffField[];
  /** The publish run's verbatim "missing" lines (incl. stuck/no-next messages). */
  blockers: string[];
  /** Absolute paths of the photos not uploaded yet (empty when all went through). */
  remaining_photos: string[];
  preview_png: string | null;
  cdp_port: number | null;
  /** Ready-to-run attach command for the recommended driver (only when cdp_port is known). */
  driver_hint?: string;
  created_at: string;
}

/* ───────────────────────────── dev-browser ───────────────────────────── */

export const DEV_BROWSER_BIN = "dev-browser";
export const DEV_BROWSER_INSTALL_HINT = "optional: npm i -g dev-browser for snapshot/ref driving";

/** The attach command for the scraper window on `port` (never a launch). */
export function devBrowserCommand(port: number | string): string {
  return `${DEV_BROWSER_BIN} --connect ${port}`;
}

/** Absolute path of an executable named `name` on PATH, or null. Sync, spawns nothing. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const exts = platform === "win32" ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const sep = platform === "win32" ? ";" : ":";
  for (const dir of (env.PATH ?? env.Path ?? "").split(sep)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // not there / not executable
      }
    }
  }
  return null;
}

export interface DevBrowserInfo {
  available: boolean;
  /** The attach command (what to run once installed when not available). */
  command: string;
}

export function detectDevBrowser(port: number, which: (name: string) => string | null = findOnPath): DevBrowserInfo {
  return { available: which(DEV_BROWSER_BIN) !== null, command: devBrowserCommand(port) };
}

const REPORT_TO_LOGICAL: Record<string, LogicalFieldName> = {
  title: "title",
  category: "category",
  description: "description",
  price: "price",
  zipcode: "location",
  address: "location",
  condition: "condition",
  shipping: "shipping",
};

const fold = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*\*$/, "") // the form's required asterisk (« État* »)
    .trim();

/** The annonce value for a fill-report field name (`title`, `attr:brand`, or a form label). */
export function annonceValue(a: Annonce, field: string): string | null {
  const logical = REPORT_TO_LOGICAL[field];
  if (logical) return logicalValue(a, logical)?.value ?? null;
  const key = field.startsWith("attr:") ? field.slice(5) : field;
  const kind = realEstateKind(a.category);
  const attrs = kind ? estateAttributes(a.attributes, kind).values : (a.attributes ?? {});
  if (key in attrs) return String(attrs[key]);
  const hit = Object.keys(attrs).find((k) => fold(k) === fold(key));
  return hit ? String(attrs[hit]) : null;
}

export function buildHandoff(
  a: Annonce,
  photos: string[],
  report: FillReport,
  result: Pick<PublishResult, "reason" | "error">,
  cdpPort: number | null,
): Handoff {
  const missing: HandoffField[] = report.fields
    .filter((f) => !f.filled)
    .map((f) => {
      const value = annonceValue(a, f.field);
      return {
        field: (f.field.startsWith("attr:") ? f.field.slice(5) : f.field).replace(/\s*\*$/, ""),
        required: f.required,
        value,
        ...(value === null ? { note: "not in annonce.md — ask the user" } : {}),
      };
    });
  const steps = report.formMapSteps ?? [];
  const last = steps.at(-1);
  return {
    reason: result.reason ?? "unknown",
    ...(result.error ? { error: result.error } : {}),
    wizard_stop: report.wizard?.stop,
    step: steps.length ? { index: steps.length, title: last?.step?.title ?? "" } : null,
    missing,
    blockers: report.missing,
    remaining_photos: report.uploadedPhotos < photos.length ? photos.slice(report.uploadedPhotos) : [],
    preview_png: report.previewPng ?? null,
    cdp_port: cdpPort,
    ...(cdpPort ? { driver_hint: devBrowserCommand(cdpPort) } : {}),
    created_at: new Date().toISOString(),
  };
}

export function handoffPath(dir: string): string {
  return path.join(dir, HANDOFF_FILENAME);
}

export function readHandoff(dir: string): Handoff | null {
  try {
    return JSON.parse(fs.readFileSync(handoffPath(dir), "utf8")) as Handoff;
  } catch {
    return null;
  }
}

/** Remove handoff.json (true if one was there). */
export function clearHandoff(dir: string): boolean {
  try {
    fs.unlinkSync(handoffPath(dir));
    return true;
  } catch {
    return false;
  }
}

/**
 * End-of-run bookkeeping for `publish`: on success drop a stale handoff.json; on a
 * HANDOFF_REASONS failure write one (and point push-readiness.json at it). Other
 * outcomes (login-required, diagnostic, dry-run) leave handoff.json untouched.
 */
export function settleHandoff(dir: string, a: Annonce, photos: string[], r: PublishResult, cdpPort: number | null): PublishResult {
  if (r.ok) {
    if (clearHandoff(dir)) logger.info(`Removed the stale ${HANDOFF_FILENAME}`);
    return r;
  }
  if (!r.report || !(HANDOFF_REASONS as readonly string[]).includes(r.reason ?? "")) return r;
  const h = buildHandoff(a, photos, r.report, r, cdpPort);
  const file = handoffPath(dir);
  try {
    fs.writeFileSync(file, JSON.stringify(h, null, 2));
  } catch {
    return r;
  }
  r.handoff = file;
  if (r.report.readiness && r.report.readinessPath) {
    r.report.readiness.handoff = file;
    writeReadiness(r.report.readinessPath, r.report.readiness);
  }
  logger.warn(
    `handoff → computer use: read annonces/${a.slug}/${HANDOFF_FILENAME}, then finish in the open browser window (${shellCommand("leboncoin", "cu-sheet", a.slug)})`,
  );
  return r;
}

/* ─────────────────────────────── cu-sheet ─────────────────────────────── */

export interface CuStep {
  index: number;
  title: string;
  /** Labels of the required controls on that step. */
  required: string[];
  /** Every visible label on that step (required ones included). */
  labels: string[];
}

export interface CuSheet {
  slug: string;
  action: "publish";
  deposit_url: string;
  /** Same as deposit_url: the page `open <slug> --real` opens for this action. */
  start_url: string;
  handoff: Handoff | null;
  values: {
    title: string;
    category: string;
    description: string;
    price: number;
    zipcode: string;
    city?: string;
    /** Full street address for « Remise du bien » (private; absent = ask the user). */
    address?: string;
    condition?: string;
    shipping?: boolean;
    attributes: Record<string, string>;
    photos: string[];
    /** The folder holds images that `photos:` does not list: they stay private. */
    selection: boolean;
    /** Absolute path of the photos folder (what to paste in the OS file dialog). */
    photos_dir: string;
  };
  /** Per-step labels from form-map.json (null when it does not exist yet). */
  form_steps: CuStep[] | null;
  safety: string[];
}

interface RawField {
  label?: string;
  altLabels?: string[];
  key?: string;
  required?: boolean;
}
interface RawStep {
  step?: { title?: string };
  fields?: RawField[];
}

/** Per-step visible labels + required ones, from form-map.json (`{ steps }` or a single map). */
export function readFormSteps(dir: string): CuStep[] | null {
  let raw: { steps?: RawStep[] } & RawStep;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, FORM_MAP_FILENAME), "utf8"));
  } catch {
    return null;
  }
  const steps: RawStep[] = Array.isArray(raw.steps) ? raw.steps : Array.isArray(raw.fields) ? [raw] : [];
  return steps.map((s, i) => {
    const labels: string[] = [];
    const required: string[] = [];
    for (const f of s.fields ?? []) {
      const label = (f.label || f.altLabels?.[0] || f.key || "").trim();
      if (!label) continue;
      if (!labels.includes(label)) labels.push(label);
      if (f.required && !required.includes(label)) required.push(label);
    }
    return { index: i + 1, title: s.step?.title ?? "", required, labels };
  });
}

export function buildCuSheet(dir: string, a: Annonce): CuSheet {
  const kind = realEstateKind(a.category);
  const attrs = kind && estateAttributes(a.attributes, kind);
  const safety = safetyRules(!!kind);
  if (attrs?.invalid) safety.push(DPE_WARNING);
  if (kind === "rental") safety.push(`If rent is split or ambiguous, stop. ${RENT_QUESTION}`);
  return {
    slug: a.slug,
    action: "publish",
    deposit_url: DEPOSIT_URL,
    start_url: DEPOSIT_URL,
    handoff: readHandoff(dir),
    values: {
      title: a.title,
      category: a.category,
      description: a.description,
      price: a.price,
      zipcode: a.zipcode,
      ...(a.city ? { city: a.city } : {}),
      ...(a.address?.trim() ? { address: a.address.trim() } : {}),
      ...(a.condition ? { condition: a.condition } : {}),
      ...(!kind && a.shipping !== undefined ? { shipping: a.shipping } : {}),
      attributes: attrs?.values ?? { ...a.attributes },
      photos: resolvePhotoPaths(dir, a),
      selection: listPhotoFiles(dir).length > new Set(a.photos).size && a.photos.length > 0,
      photos_dir: path.resolve(dir, PHOTOS_DIRNAME),
    },
    form_steps: readFormSteps(dir),
    safety,
  };
}

/** Render the sheet as an ordered, human/agent-readable checklist. */
export function renderCuSheet(s: CuSheet): string {
  const v = s.values;
  const estate = isRealEstateCategory(v.category);
  const slug = shellArg(s.slug);
  const L: string[] = [`# Computer-use fill sheet — ${s.slug}`, ""];
  L.push("Generated by `leboncoin cu-sheet` from annonce.md. Fill ONLY these values, in this order, by finding each field by its visible label.");
  L.push("");

  const h = s.handoff;
  if (h) {
    L.push("## Resume from the CDP handoff", "");
    const at = h.step ? `step ${h.step.index}${h.step.title ? ` « ${h.step.title} »` : ""}` : "the current step";
    L.push(`The CDP run stopped (\`${h.reason}\`${h.wizard_stop ? `, wizard: ${h.wizard_stop}` : ""}${h.error ? ` — ${h.error}` : ""}) at ${at}.`);
    L.push(
      `Resume from ${at} in the scraper window that is still open${h.cdp_port ? ` (CDP port ${h.cdp_port})` : ""}; do not restart the deposit. (This is the advanced CDP engine's window, not your own browser.)`,
    );
    if (h.missing.length) {
      L.push("", "Remaining fields:");
      for (const m of h.missing) L.push(`- [ ] ${m.field}${m.required ? " (required)" : ""}: ${m.value ?? `— ${m.note ?? "ask the user"}`}`);
    }
    if (h.remaining_photos.length) {
      L.push("", "Remaining photos:");
      for (const p of h.remaining_photos) L.push(`- [ ] ${p}`);
    }
    if (h.blockers.length) {
      L.push("", "Reported by the run:");
      for (const b of h.blockers) L.push(`- ${b}`);
    }
    if (h.preview_png) L.push("", `Last screenshot: ${h.preview_png}`);
    L.push("");
  }

  L.push("## 1. Open the deposit form", "");
  L.push(`- URL: ${s.deposit_url}`);
  L.push(`- Run \`leboncoin open ${slug} --real\`: it opens it in the user's own browser (already logged in) through the OS — no CDP, no scraper profile.`);
  L.push("- With Claude in Chrome, that is optional: navigate your own new tab to the URL.");
  L.push(
    `- Advanced (CDP engine): \`leboncoin open ${slug} --deposit\` opens it in the isolated scraper window (logged in once with \`leboncoin login\`) and prints the CDP port.`,
  );
  L.push("");

  const port = s.handoff?.cdp_port ?? "<port>";
  L.push("## How to drive", "");
  for (const line of ownBrowserDrivers(`leboncoin open ${slug} --real`, true, estate)) L.push(line);
  L.push(
    `3. Advanced (CDP engine, scraper window only): dev-browser attached to it — \`${devBrowserCommand(port)}\` (port printed by \`leboncoin open --deposit\`; optional: \`npm i -g dev-browser\`). Never let it launch its own browser.`,
  );
  L.push('   Loop: look (`page.snapshot({ interactive: true })`) → act by ref (`page.click("ref/eN")`, `page.fill("ref/eN", …)`) → verify (snapshot again).');
  L.push("   Work in the tab `leboncoin open` already opened (`browser.listPages()` → `browser.getPage(id)`); do not restart the deposit.");
  L.push("   For the photos, call `uploadFile` on the file input with the absolute paths below — no OS file dialog.");
  L.push("", "Example (advanced; refs come from your own snapshot):", "");
  L.push("```bash");
  L.push(`${devBrowserCommand(port)} -t 30 <<'EOF'`);
  L.push('const tab = (await browser.listPages()).find((p) => p.url.includes("deposer-une-annonce"));');
  L.push("const page = await browser.getPage(tab.id);");
  L.push("console.log(await page.snapshot({ interactive: true }));");
  L.push(`await page.fill("ref/e7", ${JSON.stringify(v.title)}); // the title field's ref`);
  L.push(`await (await page.$("input[type=file]")).uploadFile(...${JSON.stringify(v.photos)});`);
  L.push("EOF");
  L.push("```", "");

  L.push("## 2. The deposit wizard, step by step", "");
  L.push(
    (estate ? "Real-estate wizard (family « Immobilier »), seven steps. " : "Three steps. ") +
      "Find each control by its visible label. Text fields are React inputs: click the field, then type (select all + Delete first if it holds text); prefer that over `form_input`, and always read the value back before moving on.",
    "",
  );
  for (const line of estate ? realEstateWizardSteps(v) : wizardSteps(v)) L.push(line);
  L.push("");

  L.push("## Photos via the file dialog", "");
  L.push(`Photos folder: ${v.photos_dir}`, "");
  for (const line of fileDialogRecipe(v.photos.length, estate, v.selection)) L.push(line);
  L.push("");

  if (s.form_steps?.length) {
    L.push("## 3. What each step shows (form-map.json)", "");
    for (const st of s.form_steps) {
      L.push(`### Step ${st.index}${st.title ? ` — « ${st.title} »` : ""}`, "");
      L.push(`- Required: ${st.required.length ? st.required.join(", ") : "(none detected)"}`);
      const other = st.labels.filter((l) => !st.required.includes(l));
      if (other.length) L.push(`- Other labels: ${other.join(", ")}`);
      L.push("");
    }
  }

  L.push("## Safety rules", "");
  for (const r of s.safety) L.push(`- ${r.replace("<slug>", () => slug)}`);
  L.push("");
  L.push("## When the ad is live", "");
  L.push(`\`leboncoin record ${slug} --url '<ad url>'\` (writes leboncoin_url / leboncoin_id / status back to annonce.md).`);
  L.push("");
  return L.join("\n");
}

/** The publish checklist, following the live 3-step wizard (WIZARD), with the annonce.md values. */
function wizardSteps(v: CuSheet["values"]): string[] {
  const W = WIZARD;
  let n = 1;
  const L: string[] = [];
  const box = (t: string) => L.push(`${n++}. [ ] ${t}`);

  L.push(`### Step 1 — « ${W.step1} »`, "");
  box(`Title: ${v.title} — in « ${W.titleField} ».`);
  box(
    `Category: ${v.category} — typing the title reveals « ${W.suggestions} » (buttons « ${W.suggestion} »): click the one whose category is « ${v.category} »; it moves on directly. If none matches, use the « ${W.otherCategory} » dropdown and find it by name (families first). If nothing matches, pick the closest and tell the user.`,
  );
  L.push("");

  L.push(`### Step 2 — « ${W.step2} »`, "");
  box(
    `Photos (in this order — Claude in Chrome: file_upload with these paths on the hidden file input of the « ${W.photoZone} » / « ${W.photoButton} » zone, no native dialog; desktop computer use: the file dialog below; dev-browser: uploadFile with these paths):`,
  );
  for (const p of v.photos) L.push(`   - ${p}`);
  L.push(`   Then check « ${W.photosDone} » shows ${v.photos.length} photo(s), the first one labelled « ${W.cover} ».`);
  const expected: [string, string][] = Object.entries(v.attributes);
  box(
    "Leboncoin PRE-FILLS the category attributes from the title (e.g. Type, Usage, Marque, Taille d'écran). Check EVERY prefilled value against this list and fix each mismatch; fill the listed ones still empty (e.g. « Année de fabrication », AAAA). A prefilled field not in this list: leave it and tell the user what Leboncoin chose. A required field with no value here: stop and ask the user.",
  );
  if (expected.length) {
    L.push("   Attributes (field label → value):");
    for (const [k, val] of expected) L.push(`   - ${k} → ${val}`);
  } else L.push("   Attributes: (none in annonce.md)");
  if (v.condition) box(`Condition « ${W.condition} »: ${v.condition} (open the combobox, click the matching option).`);
  else
    box(
      `Condition « ${W.condition} » is required and not in annonce.md: ask the user (« État neuf », « Très bon état », « Bon état », « État satisfaisant - fonctionnel »…).`,
    );
  box(`Click « ${W.next} ».`);
  L.push("");

  L.push(`### Step 3 (final) — « ${W.step3} »`, "");
  box(
    `Description « ${W.description} »: Leboncoin PRE-FILLS it with its own AI-generated text — REPLACE it entirely with the text below, verbatim (click, Cmd+A / Ctrl+A, Delete, type), then read the value back and check it is exactly this:`,
  );
  L.push("", "````text", v.description, "````", "");
  box(`Title (Titre): check it still reads « ${v.title} ».`);
  box(`Price: « ${W.sell} » selected (not « ${W.give} »), « ${W.price} » = ${v.price} (digits only).`);
  L.push(
    `   Info for the user, do not act on it: the « ${W.recommended} » hint and the « ${W.similar} » — relay them (as extra price grounding), never change the price yourself.`,
  );
  if (v.address) {
    box(
      `« ${W.handover} » — « ${W.address} » (placeholder « ${W.addressPlaceholder} »): type ${v.address} and click the matching suggestion (a typed value without a picked suggestion is refused). Private: not shown on the ad. Never use « ${W.geolocate} ».`,
    );
  } else {
    box(
      `« ${W.handover} » — « ${W.address} »: annonce.md has no \`address\`. STOP and ask the user for the full street address (number, street, city — Leboncoin does not show it on the ad); write it into annonce.md as \`address:\`, then type it and click the matching suggestion. Never invent it, never use « ${W.geolocate} ».`,
    );
  }
  if (v.shipping !== undefined) box(`Shipping / delivery: ${v.shipping ? "yes" : "no"} (if the form offers it).`);
  box(
    `STOP before « ${W.next} »: the footer reads « ${W.confirm} » — that click PUBLISHES. Screenshot the whole step, tell the user, and click it only with their explicit go-ahead.`,
  );
  L.push("");
  L.push(`Abort cleanly: « ${W.quit} » opens « ${W.quitModal} » → « ${W.quitNoSave} » (or « ${W.saveDraft} » if the user wants a draft).`);
  return L;
}

/** The address, description and price are separate intermediate steps for Immobilier. */
export function realEstateWizardSteps(v: CuSheet["values"]): string[] {
  const W = WIZARD;
  const sale = realEstateKind(v.category) === "sale";
  const attrs = Object.entries(v.attributes);
  const lines: string[] = [];
  let n = 1;
  const box = (text: string) => lines.push(`${n++}. [ ] ${text}`);
  const step = (index: number, label: string) => lines.push(`### Step ${index}${index === 7 ? " (final)" : ""} — « ${label} »`, "");
  const next = () => {
    box(`Click « ${W.next} ».`);
    lines.push("");
  };

  step(1, W.step1);
  box(`Title: ${v.title} — in « ${W.titleField} ».`);
  box(
    `Choose exactly « ${v.category} » in « Immobilier » from the suggestions or « ${W.otherCategory} ». Stop if absent. Click « ${W.next} » only if still on this step.`,
  );
  lines.push("");

  step(2, R.address);
  if (v.address) {
    box(`« ${R.addressField} »: clear any prefill, type ${v.address} and click the matching suggestion. Never use « ${W.geolocate} ».`);
    next();
  } else {
    box(
      `« ${R.addressField} »: annonce.md has no \`address\`. STOP and ask the user for the full street address. Never invent it, never use « ${W.geolocate} ».`,
    );
    lines.push("");
  }

  step(3, R.details);
  box(
    `Check « ${R.propertyType} », surface, rooms and other criteria against the values below. « ${R.condition} » is optional. Look under « Caractéristiques » for « Vendu loué », « Climatisation » and similar options. Stop and ask for any missing required value.`,
  );
  for (const [key, value] of attrs) {
    const field = estateField(key);
    if (field !== "propertyTax" && field !== "coproCharges") lines.push(`   - ${key} → ${value}`);
  }
  if (v.condition) lines.push(`   - ${R.condition} → ${v.condition}`);
  box(
    `« ${R.energy} » / « ${R.ges} »: enter only supplied A–G grades or an explicitly stated « ${R.noDpe} ». For a pending DPE, leave both empty and tell the user. If Leboncoin prefilled a grade or « ${R.noDpe} » that is not in the values above, clear it, or STOP and ask the user: it is a legal statement.`,
  );
  next();

  step(4, R.photos);
  box(`Photos (in this order): use file_upload on the hidden input in « ${R.photoZone} » or the file dialog below.`);
  for (const photo of v.photos) lines.push(`   - ${photo}`);
  box(`Check ${v.photos.length} thumbnail(s) and the first « ${W.cover} ».`);
  next();

  step(5, R.describe);
  box(
    `Check « ${R.titleField} » reads « ${v.title} ». Type the body verbatim in « ${W.description} », then verify the text and character count. Do not use « ${R.aiDescription} ».`,
  );
  lines.push("", "````text", v.description, "````", "");
  next();

  step(6, R.price);
  if (sale) {
    box(`« ${R.priceField} » = ${v.price} (digits only).`);
    const amount = (name: string) => attrs.find(([key]) => estateField(key) === name)?.[1] ?? "(not in annonce.md: leave empty)";
    box(`« ${R.propertyTax} » = ${amount("propertyTax")}; « ${R.coproCharges} » = ${amount("coproCharges")}.`);
  } else {
    box(`« Loyer » = ${v.price} € only for a single unambiguous rent. If the form distinguishes charges, STOP. ${RENT_QUESTION}`);
  }
  next();

  step(7, R.contact);
  box(`Check the prefilled email and phone. Preserve « ${R.hideNumber} » and keep « ${R.canvassing} » OFF.`);
  box(
    `STOP before « ${W.next} »: the footer reads « ${R.confirm} » — that click PUBLISHES and accepts the terms. Screenshot the whole step and click only with the user's explicit go-ahead.`,
  );
  lines.push("", `Abort cleanly: « ${W.quit} » opens « ${W.quitModal} » → « ${W.quitNoSave} » (or « ${W.saveDraft} » if the user wants a draft).`);
  return lines;
}

/**
 * The two drivers for the user's own browser, in order of preference: the Claude in Chrome
 * extension (when its tools are in the session), else desktop computer use on the window
 * `openCmd` opened. `photos`: add each driver's photo-upload line.
 */
export function ownBrowserDrivers(openCmd: string, photos: boolean, estate = false): string[] {
  const L = [
    "1. Preferred: the Claude in Chrome extension, if its tools (`mcp__claude-in-chrome__*`) are available in this session. It drives the user's real, logged-in Chrome or Brave, so `open --real` is optional.",
    "   - `tabs_context_mcp`, then `tabs_create_mcp`: work in a new tab of your own, `navigate` it to the start URL, and close it at the end.",
    '   - Loop: look (`read_page` with `filter: "interactive"`, or `find` by label) → act by ref (`computer` to click; text fields: click, then type — Leboncoin\'s React inputs take typed text reliably, `form_input` is the fallback) → verify (`read_page` again: read every value back).',
    "   - Take a `computer` screenshot before every irreversible step (the stop rule) and check it.",
    "   - Never trigger a native alert/confirm dialog (it freezes the extension); if one appears, ask the user to dismiss it. Leboncoin's confirmations are in-page modals: fine.",
    "   - `javascript_tool` truncates its return value at ~1,000 chars: never return large data from it (write it into the page, read it with `get_page_text`).",
  ];
  if (photos) {
    L.push(
      "   - For the photos, `file_upload` on the file input's ref with the absolute paths below; never click the file input. It needs the photos folder shared with the session (e.g. a connected folder), " +
        (estate ? "use batches of about 3.8 MB or less" : "max 10 MB per call") +
        "; otherwise use desktop computer use and the file-dialog recipe below.",
    );
  }
  L.push(`2. Else: desktop computer use (screenshots, clicks, typing) on the window \`${openCmd}\` opened. Loop: screenshot → act → screenshot to verify.`);
  if (photos) L.push("   For the photos, use the OS file dialog (recipe below).");
  return L;
}

/** The OS file-dialog steps to upload every photo of `dir` (macOS, then Linux/GTK). */
export function fileDialogRecipe(count: number, estate = false, selection = false): string[] {
  const add = DEPOSIT.photoAddButton.textCandidates.map(quote).join(" / ");
  return [
    estate
      ? `1. Click the « ${R.photoZone} » zone to open the OS file dialog.`
      : `1. Click the add-photos control (« ${WIZARD.photoButton} » in the « ${WIZARD.photoZone} » zone; older labels: ${add}): the OS file dialog opens.`,
    "2. macOS: press Cmd+Shift+G, paste the photos folder path above, press Enter.",
    "   Linux (GTK): press Ctrl+L, type the photos folder path above, press Enter.",
    selection
      ? "3. Cmd/Ctrl-click ONLY the files listed above, one by one: annonce.md picks them, any other file of the folder is not for the ad. No Cmd+A."
      : "3. Press Cmd+A (Linux: Ctrl+A) to select every photo of the folder.",
    "4. Click « Ouvrir » / « Open ».",
    `5. Wait for the thumbnails, then check that ${count} thumbnail(s) show. Reorder them on the page if the order matters.`,
  ];
}

/* ───────────────────────────── action playbooks ───────────────────────────── */

/** Every account action `cu-sheet --action` and `open --action` know. */
export const CU_ACTIONS = ["publish", "edit", "delete", "renew", "mark-sold", "deactivate", "reactivate"] as const;
export type CuAction = (typeof CU_ACTIONS)[number];
export type CuManageAction = Exclude<CuAction, "publish">;

export function isCuAction(x: string): x is CuAction {
  return (CU_ACTIONS as readonly string[]).includes(x);
}

/** Parse `--action` (undefined → publish); throws on an unknown action. */
export function parseCuAction(raw: string | undefined): CuAction {
  if (raw === undefined) return "publish";
  if (!isCuAction(raw)) throw new Error(`--action must be one of ${CU_ACTIONS.join(", ")} (got "${raw}")`);
  return raw;
}

function quote(t: string): string {
  return `« ${t} »`;
}
function labels(b: ButtonSelector): string {
  return b.textCandidates.map(quote).join(" / ");
}
function anyOf(markers: string[]): string {
  return markers.map(quote).join(", ");
}

interface ActionPlan {
  /** Local statuses this action expects (same as the CDP engine; a mismatch is a note, not a refusal). */
  allow: AnnonceStatus[];
  /** What it does, one line. */
  summary: string;
  control: ButtonSelector;
  /** Confirmation dialog control (if the site asks). */
  confirm?: ButtonSelector;
  /** The proof the CDP engine requires before changing the local status. */
  proof: string[];
  /** The stop rule before the decisive click. */
  stop: string;
  /** `record --status` value (edit: the current status instead). */
  record: string;
  /** Start in « Mes annonces » even when the ad URL is known (a paused ad's page may be hidden). */
  listingFirst?: boolean;
  /** « Mes annonces » bulk path: the button at the top of the list and the tab(s) to look in. */
  bulk?: { button: string; tabs: string[] };
}

/** The « Mes annonces » list as seen live (2026-11). */
export const MY_ADS = {
  online: "En ligne",
  expired: "Expirées",
  search: "Recherchez dans vos annonces",
  searchButton: "Rechercher",
  selectAll: "Sélectionner toutes les annonces",
  empty: "C'est désert ici !",
} as const;

const IRREVERSIBLE_STOP =
  "Irreversible: ask the user to confirm in the chat (this exact ad, by title and price) before the click and its confirmation. Their explicit go-ahead is the consent.";
const REVERSIBLE_STOP = "Reversible: the user's request is the consent. Still check the ad (title, price) on a screenshot before the click.";

const ACTION_PLANS: Record<CuManageAction, ActionPlan> = {
  edit: {
    allow: ["published", "paused"],
    summary: "Re-open the ad's modify form and make it match annonce.md (photos stay as they are).",
    control: MANAGE.editButton,
    proof: ["after saving, the ad page shows the new values (title, price, description)"],
    stop: `Stop before ${labels(MANAGE.saveButton)}: screenshot the filled form and let the user review and save it, unless they explicitly asked you to save.`,
    record: "published",
  },
  delete: {
    allow: ["published", "paused"],
    summary: "Remove the ad from Leboncoin. Irreversible.",
    control: MANAGE.deleteButton,
    confirm: MANAGE.confirmButton,
    proof: [`the page says one of: ${anyOf(MANAGE.deletedMarkers)}`, `or, reloading the ad URL, it shows one of: ${anyOf(MANAGE.goneMarkers)}`],
    stop: IRREVERSIBLE_STOP,
    record: "deleted",
    bulk: { button: "Supprimer", tabs: [MY_ADS.online] },
  },
  renew: {
    allow: ["published"],
    summary: "Bump the ad (« Remettre en avant »); no status change.",
    control: MANAGE.renewButton,
    confirm: MANAGE.manageConfirmButton,
    proof: ["Leboncoin shows no reliable confirmation text for a bump: check that « Mes annonces » lists the ad as freshly put forward."],
    stop: "A bump may open a paid-option page (a price, « options », a payment form): stop there and ask the user. Never pay and never type payment details.",
    record: "renewed",
  },
  "mark-sold": {
    allow: ["published", "paused"],
    summary: "Mark the ad as sold (it leaves the search results). Irreversible.",
    control: MANAGE.markSoldButton,
    confirm: MANAGE.manageConfirmButton,
    proof: [`the page says one of: ${anyOf(MANAGE.soldMarkers)}`],
    stop: IRREVERSIBLE_STOP,
    record: "sold",
  },
  deactivate: {
    allow: ["published"],
    summary: "Pause the ad without deleting it (reversible with reactivate).",
    control: MANAGE.deactivateButton,
    confirm: MANAGE.manageConfirmButton,
    proof: [`the page says one of: ${anyOf(MANAGE.pausedMarkers)}`, `or the ad now offers ${labels(MANAGE.reactivateButton)}`],
    stop: REVERSIBLE_STOP,
    record: "paused",
    bulk: { button: "Pause", tabs: [MY_ADS.online] },
  },
  reactivate: {
    allow: ["paused"],
    summary: "Put a paused ad back online.",
    control: MANAGE.reactivateButton,
    confirm: MANAGE.manageConfirmButton,
    proof: [`the page says one of: ${anyOf(MANAGE.reactivatedMarkers)}`, `or the ad now offers ${labels(MANAGE.deactivateButton)}`],
    stop: REVERSIBLE_STOP,
    record: "published",
    listingFirst: true,
    bulk: { button: "Réactiver", tabs: [MY_ADS.expired, MY_ADS.online] },
  },
};

export const ACTION_SAFETY = [
  "Act only on the ad described in this sheet: check its title and price on a screenshot before any click.",
  "Work in the user's own browser (`leboncoin open <slug> --real --action <action>`), where they are already logged in: never type their password, never log in for them. A login page means: stop and ask the user to log in themselves.",
  "Take a screenshot before every step and check it before moving on.",
  CLAUDE_IN_CHROME_RULE,
  "A DataDome captcha / « Vérification » page is solved by the human, never by the agent: pause and ask.",
  "Never pay, never accept a paid option, never type payment details.",
  "No proof of success → do NOT run `record`: screenshot, tell the user, and let them check « Mes annonces ».",
];

/** Where an action starts: the deposit form (publish), the ad page when known (not for reactivate), else « Mes annonces ». */
export function actionStartUrl(a: Annonce | null, action: CuAction): string {
  if (action === "publish") return DEPOSIT_URL;
  if (!a?.leboncoin_url || ACTION_PLANS[action].listingFirst) return MANAGE.listingUrl;
  return a.leboncoin_url;
}

export interface CuActionSheet {
  slug: string;
  action: CuManageAction;
  summary: string;
  start_url: string;
  /** The ad as annonce.md knows it (what to look for on screen). */
  ad: { title: string; price: number; status: AnnonceStatus; leboncoin_id: string | null; leboncoin_url: string | null };
  /** Ordered steps, as rendered in computer-use.md. */
  steps: string[];
  /** edit only: the values the modify form must end up with (from annonce.md). */
  changes?: { field: string; value: string }[];
  proof: string[];
  stop_rule: string;
  /** The exact command to run once the proof is on screen. */
  record: string;
  /** Things to check first (status mismatch, unknown ad URL…). */
  notes: string[];
  safety: string[];
}

function editChanges(dir: string, a: Annonce): { field: string; value: string }[] {
  const c: { field: string; value: string }[] = [
    { field: "Title", value: a.title },
    { field: "Description", value: a.description },
    { field: realEstateKind(a.category) === "rental" ? "Loyer" : "Price", value: `${a.price} €` },
    {
      field: "Location",
      value: isRealEstateCategory(a.category)
        ? a.address?.trim() || "Keep the current address. Ask the user before changing it."
        : `${a.zipcode}${a.city ? ` ${a.city}` : ""}`,
    },
  ];
  if (a.condition) c.push({ field: isRealEstateCategory(a.category) ? R.condition : "Condition (État)", value: a.condition });
  if (a.shipping !== undefined) c.push({ field: "Shipping / delivery", value: a.shipping ? "yes" : "no" });
  for (const [k, v] of Object.entries(a.attributes ?? {})) c.push({ field: k, value: String(v) });
  c.push({ field: "Photos", value: `leave them as they are unless the user asked (folder: ${path.resolve(dir, PHOTOS_DIRNAME)})` });
  return c;
}

export function buildActionSheet(dir: string, a: Annonce, action: CuManageAction): CuActionSheet {
  const kind = realEstateKind(a.category);
  const estateEdit = action === "edit" && kind;
  const plan = estateEdit
    ? {
        ...ACTION_PLANS.edit,
        stop: "Stop before « Valider les modifications ». Screenshot the form and get explicit consent to save. On « Boostez votre annonce ! », choose only « Modifier sans booster mon annonce ». Never pay.",
        proof: ["the site confirms the changes or shows the updated ad awaiting moderation"],
      }
    : ACTION_PLANS[action];
  const start = actionStartUrl(a, action);
  const known = Boolean(a.leboncoin_url);
  const who = `title ${quote(a.title)}, price ${a.price} €${a.leboncoin_id ? `, id ${a.leboncoin_id}` : ""}`;
  const recordStatus = action === "edit" ? (a.status === "paused" ? "paused" : "published") : plan.record;
  const slug = shellArg(a.slug);
  const record = shellCommand("leboncoin", "record", a.slug, "--url", a.leboncoin_url ?? "<ad url>", "--status", recordStatus);

  const notes: string[] = [];
  if (estateEdit) {
    const attrs = estateAttributes(a.attributes, estateEdit);
    a = { ...a, attributes: attrs.values, shipping: undefined };
    if (attrs.invalid) notes.push(DPE_WARNING);
    if (estateEdit === "rental") notes.push(`If rent is split or ambiguous, stop. ${RENT_QUESTION}`);
  }
  if (!plan.allow.includes(a.status)) {
    notes.push(
      `annonce.md says status "${a.status}" (this action expects ${plan.allow.join(" or ")}): check the ad's real state in « Mes annonces » first, and stop if the action does not apply.`,
    );
  }
  if (!known) {
    notes.push(
      "annonce.md has no leboncoin_url: find the ad in « Mes annonces » by its title and price, open it, and copy its URL from the address bar for the `record` command.",
    );
  }

  const steps: string[] = [
    `Open ${start}: with Claude in Chrome, navigate your own new tab there; else run \`leboncoin open ${slug} --real --action ${action}\` (the user's own browser). Screenshot it.`,
  ];
  steps.push("If a login page or a « Vérification » captcha shows: stop and ask the user to handle it, then screenshot again.");
  const search = `type its title in ${quote(MY_ADS.search)} → ${quote(MY_ADS.searchButton)}`;
  const find = `${search} (tabs ${quote(MY_ADS.online)} / ${quote(MY_ADS.expired)}; ${quote(MY_ADS.empty)} = not in that tab)`;
  if (start === MANAGE.listingUrl) steps.push(`In « Mes annonces » (${MANAGE.listingUrl}), find the ad's card: ${who} — ${find}.`);
  else steps.push(`The page is the ad itself: check it is ${who}. If it is gone, find its card in « Mes annonces » (${MANAGE.listingUrl}): ${find}.`);
  steps.push(
    `Find the control ${labels(plan.control)}: on the ad page, else in its « … » menu (${labels(MANAGE.overflowMenu)}), else on the ad's card in « Mes annonces ».`,
  );
  if (plan.bulk) {
    const tabs = plan.bulk.tabs.map(quote).join(" or ");
    steps.push(
      `Alternative — the « Mes annonces » list (${MANAGE.listingUrl}): open the ${tabs} tab${plan.bulk.tabs.length > 1 ? " (check both)" : ""}, ${search}, then tick ONLY this ad's checkbox — never ${quote(MY_ADS.selectAll)}. Screenshot and check that exactly one ad is ticked and that it is this one; the bulk button ${quote(plan.bulk.button)} at the top of the list then acts on it.`,
    );
  }
  if (estateEdit) {
    steps.push("Click « Modifier ». Check every section on the single page against the values below. Preserve contact details and leave canvassing off.");
    steps.push(`STOP RULE: ${plan.stop}`);
  } else if (action === "edit") {
    steps.push("Click it: the modify form opens (the same wizard as the deposit). Screenshot it.");
    steps.push(
      "Make every field match the values below, finding each by its visible label; the category usually cannot be changed. Move through the steps with « Continuer ».",
    );
    steps.push(`STOP RULE: ${plan.stop}`);
  } else {
    steps.push(`STOP RULE: ${plan.stop}`);
    steps.push("Click the control. Screenshot.");
    if (plan.confirm) steps.push(`If a confirmation dialog shows, click ${labels(plan.confirm)}. Screenshot.`);
  }
  steps.push(`Look for the proof of success: ${plan.proof.join("; ")}.`);
  steps.push(`Only with that proof, run \`${record}\`${known ? "" : " (replace <ad url> with the ad's URL, inside the quotes)"}.`);

  return {
    slug: a.slug,
    action,
    summary: plan.summary,
    start_url: start,
    ad: { title: a.title, price: a.price, status: a.status, leboncoin_id: a.leboncoin_id ?? null, leboncoin_url: a.leboncoin_url ?? null },
    steps,
    ...(action === "edit" ? { changes: editChanges(dir, a) } : {}),
    proof: plan.proof,
    stop_rule: plan.stop,
    record,
    notes,
    safety: ACTION_SAFETY.map((r) => r.replace("<slug>", () => slug).replace("<action>", action)),
  };
}

export function renderActionSheet(s: CuActionSheet): string {
  const L: string[] = [`# Computer-use playbook — ${s.action} — ${s.slug}`, ""];
  L.push(`Generated by \`leboncoin cu-sheet ${shellArg(s.slug)} --action ${s.action}\` from annonce.md. ${s.summary}`);
  L.push("Done by computer use in the user's own, already logged-in browser.", "");
  L.push("## The ad", "");
  L.push(`- Title: ${s.ad.title}`, `- Price: ${s.ad.price} €`, `- Local status: ${s.ad.status}`);
  L.push(`- leboncoin_id: ${s.ad.leboncoin_id ?? "(unknown)"}`, `- leboncoin_url: ${s.ad.leboncoin_url ?? "(unknown: find it in « Mes annonces »)"}`);
  L.push(`- Start URL: ${s.start_url}`, "");
  if (s.notes.length) {
    L.push("## Check first", "");
    for (const n of s.notes) L.push(`- ${n}`);
    L.push("");
  }
  L.push("## How to drive", "");
  for (const line of ownBrowserDrivers(`leboncoin open ${shellArg(s.slug)} --real --action ${s.action}`, false)) L.push(line);
  L.push("");
  L.push("## Steps", "");
  s.steps.forEach((st, i) => L.push(`${i + 1}. [ ] ${st}`));
  L.push("");
  if (s.changes) {
    L.push("## Values the form must end up with (annonce.md)", "");
    for (const c of s.changes) {
      if (c.field === "Description") L.push("- Description (type it verbatim):", "", "````text", c.value, "````", "");
      else L.push(`- ${c.field}: ${c.value}`);
    }
    L.push("");
  }
  L.push("## Proof of success", "");
  for (const p of s.proof) L.push(`- ${p}`);
  L.push("", "## Stop rule", "", s.stop_rule, "");
  L.push("## Safety rules", "");
  for (const r of s.safety) L.push(`- ${r}`);
  L.push("", "## Afterwards", "", `\`${s.record}\``, "");
  return L.join("\n");
}

export interface CuSheetResult {
  ok: boolean;
  validation: ValidationResult;
  sheet?: CuSheet | CuActionSheet;
  /** Where computer-use.md was written. */
  path?: string;
  /** Why the sheet was refused, when it is not a validation failure. */
  error?: string;
}

/**
 * `cu-sheet <slug> [--action <a>]`: write computer-use.md.
 *  - publish: refuses an invalid annonce (the full validate gate).
 *  - edit: refuses invalid values (the same gate minus its `status: draft` rule).
 *  - other actions: no content gate. Only a `deleted` annonce is refused; a missing
 *    leboncoin_url or a status mismatch becomes a « Check first » note (find the ad in
 *    « Mes annonces » by title and price) instead of a refusal.
 */
export function runCuSheet(annoncesDir: string, slug: string, action: CuAction = "publish"): CuSheetResult {
  const dir = path.join(annoncesDir, slug);
  const full = validateAnnonce(dir);
  const gate = action === "publish" ? () => true : action === "edit" ? (f: string) => f !== "status" : (f: string) => f === "file";
  const issues = full.issues.filter((i) => gate(i.field));
  const validation: ValidationResult = { ...full, issues, ok: issues.length === 0 };
  if (!validation.ok) return { ok: false, validation };
  const a = parseAnnonce(dir);
  if (action !== "publish" && a.status === "deleted") {
    return { ok: false, validation, error: `annonce "${slug}" is "deleted": there is no ad left to ${action}` };
  }
  const file = path.join(dir, CU_SHEET_FILENAME);
  const sheet = action === "publish" ? buildCuSheet(dir, a) : buildActionSheet(dir, a, action);
  fs.writeFileSync(file, sheet.action === "publish" ? renderCuSheet(sheet) : renderActionSheet(sheet));
  return { ok: true, validation, sheet, path: file };
}

/* ───────────────────────────────── open ───────────────────────────────── */

export interface OpenOptions {
  /** Navigate here (wins over everything else). */
  url?: string;
  /** Open the deposit form even if the annonce is already published. */
  deposit?: boolean;
  /** Open the start page of this account action (see actionStartUrl). */
  action?: CuAction;
}

export interface OpenDeps {
  connect: (url: string) => Promise<CDPClient>;
  /** The CDP port of the browser `connect` reached. */
  port: () => Promise<number>;
  /** PATH lookup for the optional dev-browser driver (default: findOnPath). */
  which: (name: string) => string | null;
}

export interface OpenResult {
  url: string;
  port: number;
  endpoint: string;
  devBrowser: DevBrowserInfo;
}

/** --url > the action's start page (--action) > the slug's live ad (published/paused, unless --deposit) > the deposit form. */
export function resolveOpenUrl(annoncesDir: string, slug: string | undefined, opts: OpenOptions = {}): string {
  if (opts.url) {
    if (!/^https?:\/\//i.test(opts.url)) throw new Error(`--url must be an http(s) URL (got "${opts.url}")`);
    return opts.url;
  }
  if (opts.action) return actionStartUrl(slug ? parseAnnonce(path.join(annoncesDir, slug)) : null, opts.action);
  if (slug && !opts.deposit) {
    const a = parseAnnonce(path.join(annoncesDir, slug));
    if (a.leboncoin_url && (a.status === "published" || a.status === "paused")) return a.leboncoin_url;
  }
  return DEPOSIT_URL;
}

async function defaultOpenConnect(url: string): Promise<CDPClient> {
  const { connectAndNavigate } = await import("./browser");
  return connectAndNavigate(url);
}

async function defaultOpenPort(): Promise<number> {
  const { config } = await import("./config");
  return config.browser.debuggingPort;
}

/** `open`: launch/reuse the scraper browser on the page, then let go of it (window stays open). */
export async function runOpen(annoncesDir: string, slug: string | undefined, opts: OpenOptions = {}, deps: Partial<OpenDeps> = {}): Promise<OpenResult> {
  const url = resolveOpenUrl(annoncesDir, slug, opts);
  const cdp = await (deps.connect ?? defaultOpenConnect)(url);
  cdp.disconnect();
  const port = await (deps.port ?? defaultOpenPort)();
  return { url, port, endpoint: `http://127.0.0.1:${port}`, devBrowser: detectDevBrowser(port, deps.which) };
}

/* ──────────────────────────── open --real ──────────────────────────── */

/** Runs an OS command (argument array, no shell) and resolves once it started. */
export type Opener = (cmd: string, args: string[]) => Promise<void>;

export interface RealOpenDeps {
  platform: NodeJS.Platform;
  /** The remembered / detected browser binary (null = unknown → the default browser). */
  browserPath: () => Promise<string | null>;
  opener: Opener;
}

export interface RealOpenResult {
  url: string;
  mode: "real";
  /** The macOS app it was opened with, or "default" (the OS default browser). */
  browser: string;
}

/** The macOS .app name of a browser binary (`/Applications/Brave Browser.app/Contents/MacOS/Brave Browser` → `Brave Browser`), or null. */
export function macAppName(binaryPath: string): string | null {
  const m = binaryPath.match(/([^/]+)\.app(?:\/|$)/);
  return m?.[1] ?? null;
}

/** The OS command that opens `url` in the user's own browser: macOS `open -a <App> <url>` (else `open <url>`), Linux `xdg-open <url>`. */
export function realOpenCommand(url: string, platform: NodeJS.Platform, browserPath: string | null): { cmd: string; args: string[]; browser: string } {
  if (platform === "darwin") {
    const app = browserPath ? macAppName(browserPath) : null;
    return app ? { cmd: "open", args: ["-a", app, url], browser: app } : { cmd: "open", args: [url], browser: "default" };
  }
  if (platform === "linux") return { cmd: "xdg-open", args: [url], browser: "default" };
  throw new Error(`open --real supports macOS and Linux only (this is ${platform}): open ${url} in your browser by hand`);
}

async function defaultBrowserPath(): Promise<string | null> {
  const { config } = await import("./config");
  return config.browser.chromePath || null;
}

/** Spawn detached with an argument array (no shell); resolves once the process started. */
async function defaultOpener(cmd: string, args: string[]): Promise<void> {
  const { spawn } = await import("node:child_process");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/** `open --real`: open the page in the user's own (already logged-in) browser through the OS — no CDP, no scraper profile. */
export async function runOpenReal(
  annoncesDir: string,
  slug: string | undefined,
  opts: OpenOptions = {},
  deps: Partial<RealOpenDeps> = {},
): Promise<RealOpenResult> {
  const url = resolveOpenUrl(annoncesDir, slug, opts);
  const platform = deps.platform ?? process.platform;
  const bin = platform === "darwin" ? await (deps.browserPath ?? defaultBrowserPath)() : null;
  const { cmd, args, browser } = realOpenCommand(url, platform, bin);
  await (deps.opener ?? defaultOpener)(cmd, args);
  return { url, mode: "real", browser };
}

/* ──────────────────────────────── record ──────────────────────────────── */

/** `renewed` = a bump: the ad stays `published`, `renewed_at` is stamped. */
export const RECORD_STATUSES = ["published", "sold", "paused", "deleted", "renewed"] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

/** The numeric list_id of a Leboncoin ad URL (same patterns `publish` uses), or null. */
export function adIdFromUrl(url: string): string | null {
  for (const re of DEPOSIT.publishedUrlPattern) {
    const m = url.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

/** A leboncoin.fr ad URL's id; throws on anything else. */
export function parseAdUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`not a URL: "${url}"`);
  }
  const host = u.hostname.toLowerCase();
  if (!/^https?:$/.test(u.protocol) || (host !== "leboncoin.fr" && !host.endsWith(".leboncoin.fr"))) {
    throw new Error(`not a leboncoin.fr URL: "${url}"`);
  }
  const id = adIdFromUrl(u.pathname + u.search);
  if (!id) throw new Error(`not a Leboncoin ad URL (expected https://www.leboncoin.fr/ad/<category>/<id>): "${url}"`);
  return id;
}

export interface RecordOptions {
  url: string;
  status?: string;
}

export interface RecordResult {
  slug: string;
  status: AnnonceStatus;
  leboncoin_id: string;
  leboncoin_url: string;
  published_at?: string;
  renewed_at?: string;
  handoffRemoved: boolean;
}

/** `record`: write back an action done by computer use (ad URL/id, status, timestamps). */
export function runRecord(annoncesDir: string, slug: string, opts: RecordOptions): RecordResult {
  const given = (opts.status ?? "published") as RecordStatus;
  if (!RECORD_STATUSES.includes(given)) throw new Error(`--status must be one of ${RECORD_STATUSES.join(", ")} (got "${opts.status}")`);
  const status: AnnonceStatus = given === "renewed" ? "published" : given;
  const id = parseAdUrl(opts.url);
  const dir = path.join(annoncesDir, slug);
  const a = parseAnnonce(dir);
  const known = a.leboncoin_id ?? (a.leboncoin_url ? adIdFromUrl(a.leboncoin_url) : null);
  if (known && known !== id && (a.status === "published" || a.status === "paused" || given !== "published")) {
    throw new Error(
      `annonce "${slug}" is ad ${known}, but this URL is ad ${id}: nothing was recorded. If annonce.md points at the wrong ad, correct leboncoin_id and leboncoin_url there first`,
    );
  }
  const now = new Date().toISOString();
  const changes: Partial<AnnonceState> = { leboncoin_url: opts.url, leboncoin_id: id, status };
  if (status === "published" && !a.published_at) changes.published_at = now;
  // Reactivated (paused → published): clear paused_at, like the CDP `reactivate`.
  if (status === "published" && a.status === "paused") changes.paused_at = undefined;
  if (given === "renewed") changes.renewed_at = now;
  if (status === "sold" && !a.sold_at) changes.sold_at = now;
  if (status === "paused" && !a.paused_at) changes.paused_at = now;
  if (status === "deleted" && !a.deleted_at) changes.deleted_at = now;
  updateAnnonce(dir, changes);
  const after = { ...a, ...changes };
  const handoffRemoved = clearHandoff(dir);
  return {
    slug,
    status,
    leboncoin_id: id,
    leboncoin_url: opts.url,
    published_at: after.published_at,
    ...(after.renewed_at ? { renewed_at: after.renewed_at } : {}),
    handoffRemoved,
  };
}
