/**
 * The CDP publish engine. Opens the deposit wizard on the logged-in stealth
 * profile and drives it step by step (deposit-wizard.ts): fills every step by
 * meaning, uploads photos, clicks « Continuer » between steps and STOPS on the
 * final review without submitting. It captures a screenshot the agent can
 * review, then (semi-auto, the default) waits for the user to review and submit
 * — which also clears DataDome at submit. `--yes` submits automatically, and only
 * from the recognised final step. On success it captures the new ad's
 * list_id/URL and writes them back to the annonce.
 *
 * fillForm returns a FillReport (which fields resolved/were filled, and what is
 * missing) so the agent can ask the user for the gaps. `--diagnostic` saves the
 * screenshot + page HTML + prints the report without submitting; `--strict`
 * refuses to submit while required fields are unresolved/missing.
 *
 * The browser connection is injected via `deps.connect` so tests exercise the
 * full flow against a fake CDP client with no browser and no config side effects
 * (importing ./browser, hence ./config, is deferred to the default path only).
 */
import path from "node:path";
import { ensureLoggedIn } from "./auth";
import type { CDPClient } from "./cdp";
import { isOnCaptcha, waitForCaptchaResolution } from "./captcha";
import { adIdFromUrl, settleHandoff } from "./computer-use";
import { adLinks, clickButton, currentUrl, hasButton, pageHasText, pageHeadings } from "./deposit-form";
import { type StepFill, type WizardOptions, type WizardStop, isOnFinalStep, runWizard } from "./deposit-wizard";
import { estateAttributes, DPE_WARNING, realEstateKind, estateStep, ESTATE_FOOTER, exemptionError, unchosenExemption } from "./real-estate";
import { logicalValue, matchFields, normalizeText } from "./field-match";
import { type FormMap, writeFormMap, introspectForm } from "./form-introspect";
import { logger } from "./logger";
import { parseAnnonce, resolvePhotoPaths, updateAnnonce } from "./markdown";
import { type PushReadiness, buildReadiness, readFormError, writeReadiness } from "./readiness";
import { ShotLog, type ShotRef, captureElement, captureScreenshot, savePageHtml } from "./screenshot";
import { DEPOSIT, ELEMENT_TARGETS, LOGICAL_FIELDS, type LogicalFieldName } from "./selectors";
import { shellCommand } from "./shell";
import type { Annonce } from "./types";
import { delay } from "./utils";
import { requireFinishedDescription } from "./validate";

export interface PublishOptions {
  /** Fill AND click publish without the manual review pause. */
  yes?: boolean;
  /** Check the annonce, the photos and the session, say what would be filled: no click, nothing typed or uploaded, no file written. */
  dryRun?: boolean;
  /** Fill + screenshot + save HTML + print the field report; submit nothing. */
  diagnostic?: boolean;
  /** Refuse to submit while any required field is unresolved/missing. */
  strict?: boolean;
  /** Capture a preview screenshot after filling (default true). */
  screenshot?: boolean;
  /** Capture the full checkpoint set (00-initial / step-NN per wizard step / 20-prefilled + element crops). */
  shots?: boolean;
  /** Max wait for the published ad to appear (default 15 min). */
  timeoutSubmitMs?: number;
}

export interface PublishDeps {
  connect: (url: string) => Promise<CDPClient>;
  /** CDP port recorded in handoff.json (default: the launched scraper browser's port). */
  cdpPort: number | null;
}

export interface FieldFill {
  field: string;
  required: boolean;
  /** The annonce provided a value for this field. */
  hasValue: boolean;
  /** The value was successfully placed into the form. */
  filled: boolean;
}

/** One wizard step as written to form-map.json. */
export type StepMap = FormMap & { fills: StepFill[]; unresolvedRequired: string[]; final: boolean };

export interface FillReport {
  fields: FieldFill[];
  /** Required fields the agent should ask the user about (empty in the annonce, or the form field wasn't found). */
  missing: string[];
  /** Non-blocking issues worth telling the user (guessed category, unmatched attributes…). */
  warnings?: string[];
  /** Values Leboncoin prefilled that the annonce says nothing about (« Type » = « Portable »): tell the user. */
  notes?: string[];
  /** How the wizard ended: `final` = parked on the last step, ready for the human to submit. */
  wizard?: { stop: WizardStop; error?: string; steps: number; category?: { picked: string; family?: string; guessed: boolean } };
  uploadedPhotos: number;
  expectedPhotos: number;
  /** Where the preview screenshot/HTML were saved (if any). */
  previewPng?: string;
  previewHtml?: string;
  /** Machine-readable "can we push?" verdict + where it was written. */
  readiness?: PushReadiness;
  readinessPath?: string;
  /** Checkpoint/element screenshots captured during the run. */
  shots?: ShotRef[];
  /** Live form map of the last step reached (every field + required + options). */
  formMap?: FormMap;
  /** Every step the wizard went through (written to form-map.json as `{ steps }`). */
  formMapSteps?: StepMap[];
  formMapPath?: string;
}

export interface PublishResult {
  ok: boolean;
  leboncoin_id?: string;
  leboncoin_url?: string;
  reason?: "login-required" | "dry-run" | "diagnostic" | "incomplete" | "not-published" | "form-error";
  /** Required fields still missing/unresolved (so the agent can ask the user). */
  missing?: string[];
  report?: FillReport;
  error?: string;
  /** handoff.json written for a computer-use finish (see computer-use.ts HANDOFF_REASONS). */
  handoff?: string;
}

const DEFAULT_SUBMIT_TIMEOUT_MS = 15 * 60 * 1_000;

async function defaultConnect(url: string): Promise<CDPClient> {
  const { connectAndNavigate } = await import("./browser");
  return connectAndNavigate(url);
}

async function defaultCdpPort(): Promise<number | null> {
  const { config } = await import("./config");
  return config.browser.debuggingPort || null;
}

/** Logical fields reported on, in form order: [logical name, report name, required]. */
const REPORTED_FIELDS: [LogicalFieldName, string, boolean][] = [
  ["category", "category", true],
  ["title", "title", true],
  ["description", "description", true],
  ["price", "price", true],
  ["location", "address", true],
  ["condition", "condition", false],
  ["shipping", "shipping", false],
];

/** What to tell the agent when the address is missing: ask, never invent, never geolocate. */
export const ADDRESS_MISSING =
  "address (missing in annonce — Leboncoin needs the full street address: number, street, city, picked among its suggestions; ask the user and write it as `address:` in annonce.md — never invent it, never use « Géolocaliser ma position »)";

/**
 * Fill the deposit wizard from the annonce (best-effort, never throws): every
 * step is filled by meaning and the wizard advances with « Continuer » until the
 * FINAL step, where it stops without submitting. Returns a FillReport.
 */
export async function fillForm(cdp: CDPClient, a: Annonce, photos: string[], shotLog?: ShotLog, wizardOpts: Partial<WizardOptions> = {}): Promise<FillReport> {
  const kind = realEstateKind(a.category);
  const attributes = kind && estateAttributes(a.attributes, kind);
  const wizard = await runWizard(cdp, a, { photos, shotLog, ...wizardOpts });
  if (attributes) a = { ...a, attributes: attributes.values, shipping: undefined };
  const written = new Set(wizard.written);
  const reached = wizard.stop === "final";
  const fields: FieldFill[] = [];
  const missing: string[] = [];
  const warnings: string[] = [];
  if (attributes?.invalid) warnings.push(DPE_WARNING);

  for (const [logical, name, required] of REPORTED_FIELDS) {
    const hasValue = logical === "category" ? !!a.category : logicalValue(a, logical) !== null;
    if (!required && !hasValue) continue;
    const filled = written.has(logical);
    fields.push({ field: name, required, hasValue, filled });
    if (!required) {
      if (hasValue && !filled)
        warnings.push(
          logical === "shipping"
            ? `shipping: the delivery choice (« ${a.shipping ? "Activer" : "Désactiver"} la livraison ») could not be set — ${a.address ? "check « Remise du bien » in the browser" : "Leboncoin shows the delivery options only once the address is set"}`
            : `${name}: could not be set — set it in the browser if the form offers it`,
        );
      continue;
    }
    if (!hasValue) missing.push(logical === "location" ? ADDRESS_MISSING : `${name} (missing in annonce)`);
    else if (!filled)
      missing.push(
        !reached
          ? `${name} (not reached — wizard stopped: ${wizard.stop})`
          : wizard.failed.includes(logical)
            ? `${name} (value not accepted by the form${logical === "location" ? " — no matching address suggestion: check the address with the user" : ""})`
            : `${name} (form field not found)`,
      );
  }
  for (const key of Object.keys(a.attributes ?? {})) {
    fields.push({ field: `attr:${key}`, required: false, hasValue: true, filled: written.has(`attr:${key}`) });
  }

  const last = wizard.steps.at(-1);
  // A required control already reported through its logical field (« Location » → address) is not listed twice.
  const reported = REPORTED_FIELDS.filter(([, name]) => missing.some((m) => m.startsWith(`${name} (`))).map(([l]) => l);
  const covered = (label: string) => reported.some((l) => LOGICAL_FIELDS[l].labels.some((w) => ` ${normalizeText(label)} `.includes(` ${normalizeText(w)} `)));
  for (const u of last?.unresolvedRequired ?? []) {
    const label = u.split(" (")[0]?.toLowerCase() ?? u;
    if (missing.some((m) => m.toLowerCase().includes(label)) || covered(label)) continue;
    fields.push({ field: u.split(" (")[0] ?? u, required: true, hasValue: false, filled: false });
    missing.push(u);
  }
  if (wizard.uploadedPhotos < photos.length) missing.push(`photos (${wizard.uploadedPhotos}/${photos.length} uploaded)`);
  if (wizard.stop === "stuck") missing.push(`step « ${last?.title ?? "?"} » refused to continue: ${wizard.error ?? "unknown error"}`);
  if (wizard.stop === "no-next") missing.push(`step « ${last?.title ?? "?"} »: no « Continuer » button found`);

  if (wizard.category?.guessed)
    warnings.push(`category: « ${a.category || "(none)"} » not offered — the site's suggestion « ${wizard.category.picked} » was picked; check it`);
  for (const k of wizard.unmatchedAttributes) warnings.push(`attribute « ${k} »: no matching field on the form (use a label from form-map.json)`);
  for (const t of wizard.failed) if (t.startsWith("attr:")) warnings.push(`attribute « ${t.slice(5)} »: value not accepted by the form`);
  const notes = wizard.prefilled.map((p) => `prefilled by Leboncoin, not in annonce.md: ${p} — check it with the user`);

  if (wizard.uploadedPhotos === 0 && photos.length) logger.warn("Could not upload photos automatically — add them manually in the browser.");
  else if (photos.length) logger.info(`Uploaded ${wizard.uploadedPhotos}/${photos.length} photo(s).`);

  return {
    fields,
    missing,
    warnings,
    notes,
    uploadedPhotos: wizard.uploadedPhotos,
    expectedPhotos: photos.length,
    wizard: { stop: wizard.stop, error: wizard.error, steps: wizard.steps.length, category: wizard.category },
    formMap: last?.formMap,
    formMapSteps: wizard.steps.map((st) => ({ ...st.formMap, fills: st.fills, unresolvedRequired: st.unresolvedRequired, final: st.final })),
  };
}

function logFillReport(r: FillReport): void {
  logger.info("Field resolution:");
  for (const f of r.fields) {
    const mark = f.filled ? "✓" : f.hasValue ? "✗" : "—";
    const note = !f.hasValue ? " [no value in annonce]" : !f.filled ? " [form field not found]" : "";
    logger.info(`  ${mark} ${f.field}${f.required ? "" : " (optional)"}${note}`);
  }
  logger.info(`  ${r.uploadedPhotos === r.expectedPhotos ? "✓" : "✗"} photos: ${r.uploadedPhotos}/${r.expectedPhotos}`);
  if (r.wizard) logger.info(`Wizard: ${r.wizard.steps} step(s), stopped: ${r.wizard.stop}${r.wizard.error ? ` (${r.wizard.error})` : ""}`);
  for (const w of r.warnings ?? []) logger.warn(w);
  for (const n of r.notes ?? []) logger.info(`Note: ${n}`);
  if (r.missing.length) logger.warn(`Ask the user about: ${r.missing.join(", ")}`);
}

/** Ids of the ads a page links to. */
async function linkedAdIds(cdp: CDPClient): Promise<Set<string>> {
  return new Set((await adLinks(cdp)).map((l) => adIdFromUrl(l.url)).filter((id): id is string => !!id));
}

/** What a link may say around our title. « Coque pour <title> » is somebody else's ad. */
const AROUND_TITLE = new Set("a acceder annonce consulter decouvrir en l la le ligne ma mon notre titre voici voir votre".split(" "));

/**
 * The ad this deposit created, when the page proves it: its own page (our title, or
 * « votre annonce est en ligne »), or the confirmation page. There, only a link that
 * says our title, and no longer one, gives the id: the page also shows other people's ads. `{}` =
 * published, address unknown. Null = no proof (another ad's page is not one).
 */
async function publishedAd(cdp: CDPClient, title: string, seen: Set<string>): Promise<{ url?: string; id?: string } | null> {
  const own = normalizeText(title);
  const names = (text: string) => !!own && ` ${normalizeText(text)} `.includes(` ${own} `);
  const isTitle = (text: string) =>
    names(text) &&
    ` ${normalizeText(text)} `
      .replace(` ${own} `, " ")
      .split(" ")
      .every((w) => !w || AROUND_TITLE.has(w));
  const href = await currentUrl(cdp);
  const id = adIdFromUrl(href);
  if (id) {
    if (seen.has(id)) return null;
    const ours = (await pageHeadings(cdp)).some(names) || (await pageHasText(cdp, DEPOSIT.publishedMarkers));
    return ours ? { url: href, id } : null;
  }
  if (!DEPOSIT.confirmedUrlPattern.some((re) => re.test(href))) return null;
  const linkedToUs = new Map<string, string>();
  for (const l of await adLinks(cdp)) {
    const linked = adIdFromUrl(l.url);
    if (linked && !seen.has(linked) && l.texts.some(isTitle)) linkedToUs.set(linked, l.url);
  }
  const [only] = linkedToUs;
  return linkedToUs.size === 1 && only ? { id: only[0], url: only[1] } : {};
}

/** Poll the page until OUR published ad shows (or timeout). `seen`: ads linked before the submission, so not ours. */
async function waitForPublished(cdp: CDPClient, timeoutMs: number, title: string, seen: Set<string>): Promise<{ url?: string; id?: string } | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await delay(2_000);
    if (cdp.closed) return null;
    if (await isOnCaptcha(cdp)) {
      await waitForCaptchaResolution(cdp);
      continue;
    }
    const ad = await publishedAd(cdp, title, seen);
    if (ad) return ad;
  }
  return null;
}

export async function runPublish(annoncesDir: string, slug: string, opts: PublishOptions = {}, deps: Partial<PublishDeps> = {}): Promise<PublishResult> {
  const dir = path.join(annoncesDir, slug);
  const a = parseAnnonce(dir);
  if (a.status !== "draft") {
    throw new Error(`annonce "${slug}" is "${a.status}", not "draft" — only drafts can be published`);
  }
  requireFinishedDescription(a);
  const photos = resolvePhotoPaths(dir, a);
  if (photos.length === 0) throw new Error(`annonce "${slug}" has no photos in photos/ to upload`);

  const connect = deps.connect ?? defaultConnect;
  const cdp = await connect(DEPOSIT.startUrl);
  try {
    const r = await drive(cdp, dir, a, photos, opts);
    const port = deps.cdpPort !== undefined ? deps.cdpPort : deps.connect ? null : await defaultCdpPort();
    return settleHandoff(dir, a, photos, r, port);
  } finally {
    cdp.disconnect();
  }
}

/**
 * `--dry-run` on a connected tab: read the first step of the form and say what the
 * annonce would put in it. The wizard's next steps need a click, so they are not
 * visited (`--diagnostic` walks them, filling as it goes).
 */
async function preview(cdp: CDPClient, a: Annonce, photos: string[]): Promise<PublishResult> {
  const missing = REPORTED_FIELDS.filter(([logical, , required]) => required && (logical === "category" ? !a.category : logicalValue(a, logical) === null)).map(
    ([logical, name]) => (logical === "location" ? ADDRESS_MISSING : `${name} (missing in annonce)`),
  );
  const map = await introspectForm(cdp);
  for (const m of matchFields(map, a).matches) {
    if (m.target.kind === "logical" && m.target.name === "photos") continue;
    logger.info(`  would fill « ${m.field.label || m.field.key} » with "${m.value.slice(0, 80)}"`);
  }
  for (const p of photos) logger.info(`  would upload ${p}`);
  if (missing.length) logger.warn(`Ask the user about: ${missing.join(", ")}`);
  logger.info("Dry run — nothing clicked, typed, uploaded or written. Every step of the form: --diagnostic (fills it, submits nothing).");
  return { ok: false, reason: "dry-run", missing };
}

/** The publish flow on a connected tab (runPublish adds the handoff bookkeeping). */
async function drive(cdp: CDPClient, dir: string, a: Annonce, photos: string[], opts: PublishOptions): Promise<PublishResult> {
  // Active pre-flight auth check (not just a URL match) so a dead session is an
  // explicit, early signal instead of a mid-flow surprise.
  const auth = await ensureLoggedIn(cdp);
  if (!auth.ok) {
    logger.error("Not logged in to Leboncoin — run `login` (or log in once in the opened browser), then retry.");
    if (opts.screenshot !== false && !opts.dryRun) await captureScreenshot(cdp, path.join(dir, "auth-state.png"));
    return { ok: false, reason: "login-required" };
  }
  if (await isOnCaptcha(cdp)) await waitForCaptchaResolution(cdp);
  if (opts.dryRun) return preview(cdp, a, photos);

  const shotLog = new ShotLog(dir);
  if (opts.shots) await shotLog.shot(cdp, "00-initial");

  // The files are checked again when they are handed to the page: photos/ may have changed since.
  const checkPhotos = () => {
    const allowed = new Set(resolvePhotoPaths(dir, a));
    const gone = photos.find((p) => !allowed.has(p));
    if (gone) throw new Error(`annonce "${a.slug}": ${gone} is no longer one of its photos — nothing was uploaded`);
  };
  const report = await fillForm(cdp, a, photos, opts.shots ? shotLog : undefined, { checkPhotos });
  if (report.wizard?.stop === "login-required") {
    logger.error("The session was logged out during the deposit — run `login`, then retry.");
    return { ok: false, reason: "login-required", report };
  }

  // Preview screenshot (default on) so the agent can SEE the prefilled form.
  if (opts.screenshot !== false) {
    const png = path.join(dir, "publish-preview.png");
    if (await captureScreenshot(cdp, png)) {
      report.previewPng = png;
      logger.info(`Saved form screenshot → ${png} (read it to verify before submitting)`);
    }
  }
  // Extra checkpoint + cheap element crops the agent can verify field-by-field.
  if (opts.shots) {
    await shotLog.shot(cdp, "20-prefilled");
    const shotsDir = path.join(dir, "shots");
    await captureElement(cdp, ELEMENT_TARGETS.price, path.join(shotsDir, "elem-price.png"));
    await captureElement(cdp, ELEMENT_TARGETS.photos, path.join(shotsDir, "elem-photos.png"));
    await captureElement(cdp, ELEMENT_TARGETS.submit, path.join(shotsDir, "elem-submit.png"));
  }

  // Every step's form map (fields, required, options, what was filled) — the
  // agent reads it to fill gaps in annonce.md (labels can be used as attribute keys).
  const formMapPath = path.join(dir, "form-map.json");
  if (writeFormMap(formMapPath, { steps: report.formMapSteps ?? [] })) report.formMapPath = formMapPath;

  // Push-readiness verdict — the machine-readable "can we push?" the agent reads first.
  const href = await currentUrl(cdp);
  const readiness = await buildReadiness(cdp, report, href);
  const readinessPath = path.join(dir, "push-readiness.json");
  if (writeReadiness(readinessPath, readiness)) {
    report.readiness = readiness;
    report.readinessPath = readinessPath;
  }
  logger.info(
    `Push-readiness: ${readiness.ready ? "READY" : "NOT READY"}${readiness.blockers.length ? ` — ${readiness.blockers.join("; ")}` : ""} → ${readinessPath}`,
  );

  if (opts.diagnostic) {
    const htmlPath = path.join(dir, "publish-preview.html");
    if (await savePageHtml(cdp, htmlPath)) report.previewHtml = htmlPath;
    logFillReport(report);
    logger.info("Diagnostic — nothing submitted.");
    return { ok: false, reason: "diagnostic", report, missing: report.missing };
  }

  if (opts.strict && report.missing.length) {
    logger.error(`Strict mode: ${report.missing.length} required field(s) unresolved/missing — not submitting:`);
    for (const m of report.missing) logger.error(`  - ${m}`);
    return { ok: false, reason: "incomplete", report, missing: report.missing };
  }

  const timeoutMs = opts.timeoutSubmitMs ?? DEFAULT_SUBMIT_TIMEOUT_MS;
  const seen = await linkedAdIds(cdp);
  if (opts.yes) {
    // Only ever submit from the wizard's FINAL step — never from a step whose
    // « Continuer » merely moves on (or from a page we did not recognise).
    if (report.wizard?.stop !== "final") {
      logger.error(
        `Not on the final step (wizard stopped: ${report.wizard?.stop ?? "unknown"}) — not submitting. Fix: ${report.missing.join(", ") || "see form-map.json"}`,
      );
      return { ok: false, reason: "form-error", error: `wizard stopped before the final step (${report.wizard?.stop})`, report, missing: report.missing };
    }
    // …and the page must STILL be that final step (read fresh, not from the report).
    const refuse = (error: string): PublishResult => {
      logger.error(`${error} — not submitting.`);
      return { ok: false, reason: "form-error", error, report, missing: report.missing };
    };
    // An amount the form did not take back whole would go online as another price.
    if (!report.fields.some((f) => f.field === "price" && f.filled)) return refuse(`the price (${a.price} €) is not confirmed on the form`);
    const exemption = await unchosenExemption(cdp, a.attributes);
    if (exemption) return refuse(exemptionError(exemption));
    const estate = !!realEstateKind(a.category);
    const current = await introspectForm(cdp);
    const safeToSubmit = estate
      ? estateStep(current) === "contact" && (await pageHasText(cdp, [ESTATE_FOOTER])) && report.missing.length === 0 && readiness.ready
      : estateStep(current) !== "contact" && (await isOnFinalStep(cdp, {}, current));
    if (!safeToSubmit) {
      const error = estate ? "Incomplete real-estate form or missing confirmation on « Vos coordonnées »" : "not on the final step at submit time";
      logger.error(`${error} — not submitting. Review it in the browser.`);
      return { ok: false, reason: "form-error", error, report, missing: report.missing };
    }
    logger.info("Auto-submitting (--yes)…");
    const submitControl = (await hasButton(cdp, DEPOSIT.publishButton)) ? DEPOSIT.publishButton : DEPOSIT.nextButton;
    if (!(await clickButton(cdp, submitControl))) {
      // Fail fast instead of waiting 15 min for an ad that was never submitted.
      logger.error("Could not find/click the publish button — review the form and click « Déposer mon annonce » yourself.");
      return { ok: false, reason: "form-error", error: "publish button not found", report, missing: report.missing };
    }
    await delay(1_500);
    const err = await readFormError(cdp);
    if (err) {
      logger.error(`Leboncoin rejected the form: ${err}`);
      return { ok: false, reason: "form-error", error: err, report, missing: report.missing };
    }
  } else {
    if (report.missing.length) logger.warn(`Before submitting, check: ${report.missing.join(", ")}`);
    logger.warn(
      report.wizard?.stop === "final"
        ? "Form prefilled up to the final review. Check it in the browser and submit it yourself (the last « Continuer » / « Déposer »)."
        : `Form prefilled up to « ${report.formMap?.step?.title ?? "the current step"} » — finish the remaining steps and submit in the browser yourself.`,
    );
    logger.info(`Waiting up to ${Math.ceil(timeoutMs / 60_000)} min for you to publish (--timeout-submit <ms>)…`);
  }

  const published = await waitForPublished(cdp, timeoutMs, a.title, seen);
  if (!published) {
    logger.warn(
      cdp.closed
        ? "The browser tab was closed before a published ad was seen. If you did publish it, run `record` with its URL."
        : "Did not detect a published ad before the timeout.",
    );
    report.shots = shotLog.entries();
    return { ok: false, reason: "not-published", report, missing: report.missing };
  }

  // Visual proof the ad is actually live (paired with the captured id/URL).
  if (opts.screenshot !== false) await shotLog.shot(cdp, "30-confirmation");
  report.shots = shotLog.entries();

  // Without an id, the one a former publication left would be another ad's; one recorded meanwhile stays.
  const ad = published.id || a.leboncoin_id ? { leboncoin_url: published.url, leboncoin_id: published.id } : {};
  updateAnnonce(dir, { status: "published", ...ad, published_at: new Date().toISOString() });
  if (published.url) logger.success(`Published: ${published.url}`);
  else {
    const record = shellCommand("leboncoin", "record", a.slug, "--url", "<ad url>");
    logger.warn(`Published, but the page does not say which ad is ours. Take its URL from « mes annonces », then: ${record}`);
  }
  return { ok: true, leboncoin_id: published.id, leboncoin_url: published.url, report };
}
