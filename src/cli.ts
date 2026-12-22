import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runList, runNew } from "./annonce";
import type { BrowserType } from "./config";
import { STATUSES } from "./markdown";
import { parsePrice } from "./price";
import { shellCommand } from "./shell";
import { formatValidationReport, validateAnnonce } from "./validate";
import { VERSION } from "./types";

const HELP = `leboncoin v${VERSION}
Manage your Leboncoin listings from local markdown + photos, then publish/delete
them on your own account via the Chrome DevTools Protocol. Markdown is the source
of truth; you (or the agent) write the copy, the engine just drives the browser.

Usage:
  leboncoin login [--browser brave|chrome|chromium|opera] [--reset-profile] [--copy-profile] [--cookies-file <path>] [--out <path>] [--timeout-login <ms>]
  leboncoin doctor [<slug>] [--query "<search>"] [--out <path>]
  leboncoin new <slug> [--title "<t>"] [--category "<c>"] [--notes "<texte libre>"]
                       [--price <n>] [--zipcode <cp>] [--address "<street, zip city>"] [--condition "<c>"]
                       [--attributes "k=v,k2=v2"] [--force]
  leboncoin comparables <slug> [--query "<lbc query>"] [--max-pages <n>] [--with-details]
  leboncoin comparables <slug> --own-browser [--query "<lbc query>"] [--json]
  leboncoin comparables <slug> --import <file.json>
  leboncoin validate <slug>
  leboncoin inspect <slug>
  leboncoin publish <slug> [--diagnostic] [--strict] [--shots] [--no-screenshot] [--yes] [--dry-run] [--timeout-submit <ms>]
  leboncoin delete <slug> [--yes] [--dry-run]
  leboncoin edit <slug> [--no-screenshot] [--yes] [--dry-run]
  leboncoin renew|mark-sold|deactivate|reactivate <slug> [--yes] [--dry-run]
  leboncoin list [--status draft|published|deleted|sold|paused]
  leboncoin cu-sheet <slug> [--action publish|edit|delete|renew|mark-sold|deactivate|reactivate] [--json]
  leboncoin open [<slug>] [--real] [--action <a>] [--url <u>] [--deposit] [--json]
  leboncoin record <slug> --url '<ad url>' [--status published|sold|paused|deleted|renewed]
  leboncoin scrape --query "<query|url>" [scraper options]

Commands:
  login/auth    Open the account page, actively verify you're logged in (DOM probe, not just a
                redirect), and save an auth-state screenshot. --cookies-file attaches an exported
                cookies.json (best-effort escape hatch; always re-verified). If logged out, it
                waits while you log in once in the browser. Run this before publish/delete.
                The scraper profile (~/.lbc-scraper/profile, profile-brave with --browser brave…)
                is a FRESH, isolated profile: log in to Leboncoin once by hand in that window and
                it keeps its own session, independent of your real browser. Reads (scrape,
                comparables) need no login, on any browser. --reset-profile deletes and
                re-creates it. --copy-profile seeds it from your real profile instead (opt-in:
                the shared session tokens may log your real browser out of Leboncoin).
  doctor        READ-ONLY health check against the live site: login, a search page, an ad page,
                and a walk of the deposit wizard that stops on the final review WITHOUT
                submitting. Reports how each field was found (selector / semantic / unresolved)
                in ~/.lbc-scraper/doctor-report.json. Run it first when something breaks.
                With <slug>, the walk uses that annonce and its photos.
  new           Scaffold annonces/<slug>/annonce.md + photos/ (a draft). --notes seeds the body.
  comparables   Scrape similar live listings into the folder (price/keyword grounding).
                --own-browser: no browser launched; print the steps for YOUR OWN browser (search
                URL, a javascript_tool snippet that writes the JSON into the page, get_page_text
                to read it); save that JSON to a file, then --import <file.json> writes
                comparables.json + comparables.md from it.
  validate      Structural gate: required fields, >=1 photo, real description, draft status.
  inspect       READ-ONLY: open the live deposit form and write form-map.json ({ steps: [...] }:
                every field of step 1 + required/optional + options) + initial.png/html. Types
                and submits nothing. Later steps appear once step 1 is filled: use
                publish --diagnostic to see them all.
  publish       Drive the deposit wizard step by step: fill each step by field MEANING (label /
                name, not fixed selectors), upload photos, click « Continuer », and stop ON the
                final review without submitting. Semi-auto by default: review it and submit
                yourself. --diagnostic = walk + screenshot + HTML + field report, no submit.
                --strict = refuse to submit while fields are missing. --yes = auto-submit, and
                only from the recognised final step. --shots = one screenshot per step + element
                crops + post-submit into shots/. Writes form-map.json (every step) and
                push-readiness.json. Stops when the form holds « Non soumis au DPE » and
                annonce.md does not: that exemption is the owner's to choose.
  delete        Remove a published ad (confirms unless --yes). Marked deleted locally only when
                Leboncoin proves it (message, or the ad page is gone) — else "unconfirmed".
  edit          Re-open the published ad's modify form, re-fill it from annonce.md, screenshot;
                review and save « Enregistrer » yourself (or --yes to submit).
  renew         Bump / "remettre en avant" a published ad (no status change).
  mark-sold     Mark a published/paused ad as sold (status → sold).
  deactivate    Pause a published ad without deleting it (status → paused).
  reactivate    Put a paused ad back online (status → published).
                Controls are looked up on the ad page, in its « … » menu, then in its card on
                « mes annonces »; the local status changes only with proof from the site. Clicks
                and proofs are tied to the ad's id: when in doubt, nothing is clicked.
                --dry-run (publish and every action above): say what would be done. No click,
                nothing typed, uploaded or written.
  list/status   Show local annonces and their published state.
  cu-sheet      Computer-use sheet: annonces/<slug>/computer-use.md (--json prints it). Default
                --action publish: the deposit URL, every value in form order, absolute photo
                paths + the OS file-dialog recipe, each step's labels (from form-map.json) and a
                resume block (from handoff.json); refuses an invalid annonce (exit 1). Other
                actions: an ordered playbook (start URL, how to find the ad, the controls to
                click, the proof of success, the stop rule, the record command to run after).
  open          --real: open --url, else the --action's start page, else the slug's live ad /
                the deposit form, in YOUR OWN browser through the OS (macOS open -a <remembered
                browser>, else the default browser; Linux xdg-open) — no CDP, no scraper profile.
                The default way to do any account action by computer use.
                Without --real (advanced, CDP engine): launch/reuse the scraper browser there,
                leave the window open and print the CDP port + http://127.0.0.1:<port>, and
                dev-browser --connect <port> when dev-browser is on PATH (optional driver).
  record        Write back an action done by computer use: leboncoin_url/_id (parsed from the ad
                URL), status (default published; renewed = stays published + renewed_at) and its
                timestamp. Removes handoff.json.
  scrape        The original read-only scraper (search results + ad details). Exit 2 when a page
                or an ad could not be read (listed in failed_<name>.json).

A flag the command does not support, or an extra argument, is refused before anything starts.

Common options:
  --annonces-dir <dir>   Root of the local store            (default: ./annonces)
  --browser <name>       chrome | brave | chromium | opera — remembered for next runs
  --chrome-path <bin>    Explicit browser binary (remembered too)
  --reset-profile        Delete and re-create the selected browser's scraper profile
  --copy-profile         Seed a NEW scraper profile from the real browser profile (may log the
                         real browser out of Leboncoin — opt-in only)
  --json                 Machine-readable output
  -h, --help             Show this help
  -v, --version          Show version

Site changes:
  ~/.lbc-scraper/site.json (or $LBC_SITE_OVERRIDES) extends the selector tables without a
  rebuild — see references/deposit-form-mapping.md. Start with: leboncoin doctor.

Publish/delete safety:
  Semi-auto is the default — the engine never clicks the final publish for you unless
  you pass --yes. A DataDome captcha at submit always needs a human, so --yes is not
  fully headless. These actions hit your real account; see SKILL.md.
  When publish ends not-ok for a reason a human can finish (incomplete, form-error,
  not-published) it writes annonces/<slug>/handoff.json and leaves the window open:
  finish there by computer use (leboncoin cu-sheet <slug>), then leboncoin record.
`;

/** Flags every command takes. */
const COMMON_VALUES = ["annonces-dir"];
const COMMON_BOOLS = ["json"];
/** The browser options, for every command that can launch the scraper browser. */
const BROWSER_VALUES = ["browser", "chrome-path", "port"];
const BROWSER_BOOLS = ["reset-profile", "copy-profile"];

interface CommandSpec {
  /** Positional arguments: [required, accepted]. */
  args: [number, number];
  values?: string[];
  bools?: string[];
}

const LIFECYCLE: CommandSpec = { args: [1, 1], values: BROWSER_VALUES, bools: [...BROWSER_BOOLS, "yes", "dry-run"] };
const LOGIN: CommandSpec = { args: [0, 0], values: [...BROWSER_VALUES, "cookies-file", "out", "timeout-login"], bools: BROWSER_BOOLS };
const LIST: CommandSpec = { args: [0, 0], values: ["status"] };

/**
 * What each command understands. Anything else is refused before the command starts:
 * a flag that is accepted and ignored is a promise broken in silence (a `--dry-run`
 * that deletes).
 */
const SPECS: Record<string, CommandSpec> = {
  new: { args: [1, 1], values: ["title", "category", "notes", "price", "zipcode", "address", "condition", "attributes"], bools: ["force"] },
  comparables: {
    args: [1, 1],
    values: [...BROWSER_VALUES, "query", "max-pages", "timeout", "import"],
    bools: [...BROWSER_BOOLS, "with-details", "own-browser"],
  },
  validate: { args: [1, 1] },
  inspect: { args: [1, 1], values: BROWSER_VALUES, bools: BROWSER_BOOLS },
  publish: {
    args: [1, 1],
    values: [...BROWSER_VALUES, "timeout-submit"],
    bools: [...BROWSER_BOOLS, "yes", "dry-run", "diagnostic", "strict", "no-screenshot", "shots"],
  },
  delete: LIFECYCLE,
  edit: { ...LIFECYCLE, bools: [...(LIFECYCLE.bools ?? []), "no-screenshot"] },
  renew: LIFECYCLE,
  "mark-sold": LIFECYCLE,
  deactivate: LIFECYCLE,
  reactivate: LIFECYCLE,
  list: LIST,
  status: LIST,
  "cu-sheet": { args: [1, 1], values: ["action"] },
  open: { args: [0, 1], values: [...BROWSER_VALUES, "url", "action"], bools: [...BROWSER_BOOLS, "deposit", "real"] },
  record: { args: [1, 1], values: ["url", "status"] },
  doctor: { args: [0, 1], values: [...BROWSER_VALUES, "query", "out"], bools: BROWSER_BOOLS },
  login: LOGIN,
  auth: LOGIN,
  scrape: {
    args: [0, 0],
    values: [...BROWSER_VALUES, "query", "output", "config", "timeout", "max-pages", "rate-limit", "retries", "output-dir"],
    bools: [...BROWSER_BOOLS, "with-details", "details-only", "search-only", "save-raw"],
  },
};

export const COMMANDS = new Set(Object.keys(SPECS));

const VALUE_FLAGS = new Set([...COMMON_VALUES, ...Object.values(SPECS).flatMap((c) => c.values ?? [])]);
const BOOL_FLAGS = new Set([...COMMON_BOOLS, ...Object.values(SPECS).flatMap((c) => c.bools ?? [])]);

/** Flags of one command that contradict or silence each other: refused together. */
const CONFLICTS: [command: string, flag: string, others: string[]][] = [
  ["comparables", "own-browser", ["import", "max-pages", "with-details", "timeout", ...BROWSER_VALUES, ...BROWSER_BOOLS]],
  ["comparables", "import", ["query", "max-pages", "with-details", "timeout", ...BROWSER_VALUES, ...BROWSER_BOOLS]],
  ["open", "real", ["port", ...BROWSER_BOOLS]],
  ["scrape", "config", ["query", "output"]],
  ["scrape", "search-only", ["with-details", "details-only"]],
  ...["publish", "delete", "edit", "renew", "mark-sold", "deactivate", "reactivate"].map((c): [string, string, string[]] => [c, "dry-run", BROWSER_BOOLS]),
];

/** Flags holding a whole number, with the smallest one that makes sense. */
const INTEGERS: Record<string, number> = { port: 1, timeout: 1, "timeout-login": 0, "timeout-submit": 0, "max-pages": 1, "rate-limit": 0, retries: 0 };

const SHORT: Record<string, string> = {
  q: "query",
  o: "output",
  c: "config",
  d: "with-details",
  b: "browser",
  p: "port",
};

function fail(message: string): never {
  process.stderr.write(`leboncoin: ${message}\n`);
  process.exit(1);
}

export interface Parsed {
  command: string;
  positional: string[];
  values: Record<string, string>;
  bools: Set<string>;
}

export function parseArgs(argv: string[]): Parsed {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    process.stdout.write(HELP);
    process.exit(0);
  }
  if (argv[0] === "-v" || argv[0] === "--version") {
    process.stdout.write(VERSION + "\n");
    process.exit(0);
  }

  const command = argv[0] as string;
  if (!COMMANDS.has(command)) fail(`unknown command: ${command} (run --help for usage)`);

  const values: Record<string, string> = {};
  const bools = new Set<string>();
  const positional: string[] = [];

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(HELP);
      process.exit(0);
    }
    if (arg === "-v" || arg === "--version") {
      process.stdout.write(VERSION + "\n");
      process.exit(0);
    }

    let key: string;
    let inlineVal: string | undefined;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      key = eq !== -1 ? arg.slice(2, eq) : arg.slice(2);
      if (eq !== -1) inlineVal = arg.slice(eq + 1);
    } else if (arg.startsWith("-") && arg.length > 1) {
      const mapped = SHORT[arg.slice(1)];
      if (!mapped) fail(`unknown flag: ${arg} (run --help for the supported options)`);
      key = mapped;
    } else {
      positional.push(arg);
      continue;
    }

    const spec = SPECS[command] as CommandSpec;
    if (BOOL_FLAGS.has(key) || VALUE_FLAGS.has(key)) {
      const known = [...COMMON_VALUES, ...COMMON_BOOLS, ...(spec.values ?? []), ...(spec.bools ?? [])];
      if (!known.includes(key)) fail(`--${key} is not supported by \`${command}\`: nothing was done (run --help for the supported options)`);
    }
    if (BOOL_FLAGS.has(key)) {
      if (inlineVal !== undefined) fail(`--${key} is a boolean flag and does not take a value`);
      bools.add(key);
      continue;
    }
    if (!VALUE_FLAGS.has(key)) fail(`unknown flag: --${key} (run --help for the supported options)`);

    let value: string;
    if (inlineVal !== undefined) {
      value = inlineVal;
    } else {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) fail(`missing value for --${key}`);
      value = next;
      i++;
    }
    // An empty value is an unset shell variable more often than a wish: only `new` has a use for it.
    if (value === "" && command !== "new") fail(`empty value for --${key}`);
    const min = INTEGERS[key];
    if (min !== undefined && !(/^\d+$/.test(value) && Number(value) >= min)) fail(`--${key} must be a whole number, ${min} or more (got "${value}")`);
    values[key] = value;
  }

  const [required, accepted] = (SPECS[command] as CommandSpec).args;
  if (positional.length < required) fail(`missing <slug> (e.g. leboncoin ${command} macbook-air-m1)`);
  if (positional.length > accepted) fail(`unexpected argument "${positional[accepted]}" for \`${command}\`: nothing was done`);
  const given = (flag: string): boolean => flag in values || bools.has(flag);
  for (const [cmd, flag, others] of CONFLICTS) {
    if (cmd !== command || !given(flag)) continue;
    const clash = others.find(given);
    if (clash) fail(`--${flag} and --${clash} cannot be used together`);
  }

  return { command, positional, values, bools };
}

function annoncesDirOf(p: Parsed): string {
  return resolve(p.values["annonces-dir"] ?? "./annonces");
}

function intOf(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : Number(raw); // checked by parseArgs (INTEGERS)
}

/** The whole amount, or a refusal: « 259 000 » is never read as 259. */
function priceOf(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const price = parsePrice(raw);
  if (price === null) fail(`--price "${raw}" is not an amount in euros (e.g. 650, "259 000", "1.250,50")`);
  return price as number;
}

/** Parse `--attributes "brand=Apple,model=MacBook Air M1"` into a map. */
function parseAttributes(raw: string | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const eq = pair.indexOf("=");
    const k = pair.slice(0, eq).trim();
    if (eq === -1 || !k) fail(`--attributes "${pair.trim()}" is not a k=v pair (a value holding a comma goes in annonce.md)`);
    out[k] = pair.slice(eq + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

function requireSlug(p: Parsed): string {
  return p.positional[0] as string; // parseArgs refused the command without it
}

/** Commands that drive the browser and pick it up from --browser / --chrome-path / --reset-profile. */
const BROWSER_COMMANDS = new Set(["login", "auth", "inspect", "publish", "delete", "edit", "renew", "mark-sold", "deactivate", "reactivate", "doctor", "open"]);

/**
 * Before any live command: apply ~/.lbc-scraper/site.json (site-drift overrides,
 * no rebuild) and select the browser. scrape/comparables select theirs themselves.
 */
async function prepareSite(p: Parsed): Promise<void> {
  if (!BROWSER_COMMANDS.has(p.command) && p.command !== "scrape" && p.command !== "comparables") return;
  const { applySiteOverrides } = await import("./site-overrides");
  applySiteOverrides();
  if (!BROWSER_COMMANDS.has(p.command)) return;
  if (p.values.browser || p.values["chrome-path"] || p.bools.has("reset-profile") || p.bools.has("copy-profile")) {
    const { selectBrowser } = await import("./config");
    selectBrowser({
      browser: p.values.browser as BrowserType | undefined,
      chromePath: p.values["chrome-path"],
      resetProfile: p.bools.has("reset-profile"),
      copyProfile: p.bools.has("copy-profile"),
    });
  }
  const port = intOf(p.values.port);
  if (port) {
    const { config } = await import("./config");
    config.browser.debuggingPort = port;
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const p = parseArgs(argv);
  const json = p.bools.has("json");
  await prepareSite(p);

  switch (p.command) {
    case "new": {
      const slug = requireSlug(p);
      const r = runNew(annoncesDirOf(p), slug, {
        title: p.values.title,
        category: p.values.category,
        notes: p.values.notes,
        price: priceOf(p.values.price),
        zipcode: p.values.zipcode,
        address: p.values.address,
        condition: p.values.condition,
        attributes: parseAttributes(p.values.attributes),
        force: p.bools.has("force"),
      });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      else {
        process.stderr.write(`leboncoin: created ${r.markdown}\n`);
        process.stderr.write(`  add photos to ${r.dir}/photos/, write the description, then: ${shellCommand("leboncoin", "validate", slug)}\n`);
      }
      return;
    }

    case "list":
    case "status": {
      if (p.values.status && !(STATUSES as string[]).includes(p.values.status))
        fail(`--status must be one of ${STATUSES.join(", ")} (got "${p.values.status}")`);
      const rows = runList(annoncesDirOf(p), p.values.status);
      if (json) {
        process.stdout.write(JSON.stringify(rows, null, 2) + "\n");
        return;
      }
      if (rows.length === 0) {
        process.stderr.write("leboncoin: no annonces found\n");
        return;
      }
      const out = rows.map((r) => `  ${r.status.padEnd(9)} ${r.slug.padEnd(28)} ${String(r.price).padStart(7)} €  ${r.title}`);
      process.stdout.write([`leboncoin: ${rows.length} annonce(s)`, ...out].join("\n") + "\n");
      return;
    }

    case "validate": {
      const slug = requireSlug(p);
      const r = validateAnnonce(resolve(annoncesDirOf(p), slug));
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      else process.stdout.write(formatValidationReport(r) + "\n");
      if (!r.ok) process.exit(1);
      return;
    }

    case "scrape": {
      const { runScrape } = await import("./scrape");
      const r = await runScrape({
        query: p.values.query,
        output: p.values.output,
        configFile: p.values.config,
        detailsOnly: p.bools.has("details-only"),
        searchOnly: p.bools.has("search-only"),
        withDetails: p.bools.has("with-details"),
        resetProfile: p.bools.has("reset-profile"),
        copyProfile: p.bools.has("copy-profile"),
        browser: p.values.browser as BrowserType | undefined,
        chromePath: p.values["chrome-path"],
        debuggingPort: intOf(p.values.port),
        pageTimeout: intOf(p.values.timeout),
        maxRetries: intOf(p.values.retries),
        rateLimit: intOf(p.values["rate-limit"]),
        maxPages: intOf(p.values["max-pages"]),
        outputDir: p.values["output-dir"],
        saveRaw: p.bools.has("save-raw"),
      });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      if (!r.complete) process.exit(2);
      return;
    }

    case "comparables": {
      const slug = requireSlug(p);
      const importFile = p.values.import;
      if (importFile !== undefined || p.bools.has("own-browser")) {
        const own = await import("./comparables-own");
        try {
          if (importFile !== undefined) {
            const r = own.importComparables(annoncesDirOf(p), slug, resolve(importFile));
            if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
            else process.stderr.write(`leboncoin: wrote ${r.count} comparable(s) to ${r.mdPath}\n`);
          } else {
            const plan = own.ownBrowserComparables(annoncesDirOf(p), slug, p.values.query);
            process.stdout.write(json ? JSON.stringify(plan, null, 2) + "\n" : own.renderOwnBrowserPlan(plan));
          }
        } catch (e) {
          fail((e as Error).message);
        }
        return;
      }
      const { runComparables } = await import("./comparables");
      const r = await runComparables(annoncesDirOf(p), slug, {
        query: p.values.query,
        maxPages: intOf(p.values["max-pages"]),
        withDetails: p.bools.has("with-details"),
        browser: p.values.browser as BrowserType | undefined,
        chromePath: p.values["chrome-path"],
        resetProfile: p.bools.has("reset-profile"),
        copyProfile: p.bools.has("copy-profile"),
        debuggingPort: intOf(p.values.port),
        pageTimeout: intOf(p.values.timeout),
      });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      if (!r.complete) process.exit(2);
      return;
    }

    case "cu-sheet": {
      const slug = requireSlug(p);
      const { parseCuAction, runCuSheet } = await import("./computer-use");
      let action: ReturnType<typeof parseCuAction>;
      try {
        action = parseCuAction(p.values.action);
      } catch (e) {
        fail((e as Error).message);
      }
      const r = runCuSheet(annoncesDirOf(p), slug, action);
      if (r.error) fail(r.error);
      if (!r.ok) {
        process.stdout.write(formatValidationReport(r.validation) + "\n");
        fail(`refusing to build a computer-use sheet for an invalid annonce — fix it, then: ${shellCommand("leboncoin", "validate", slug)}`);
      }
      if (json) process.stdout.write(JSON.stringify(r.sheet, null, 2) + "\n");
      else {
        process.stderr.write(`leboncoin: wrote ${r.path}\n`);
        const sheet = r.sheet;
        if (sheet?.action === "publish" && sheet.handoff)
          process.stderr.write(`  resume from the CDP handoff (${sheet.handoff.reason}) — see the top of the sheet\n`);
        if (sheet)
          process.stderr.write(`  next: ${shellCommand("leboncoin", "open", slug, "--real", ...(action === "publish" ? [] : ["--action", action]))}\n`);
      }
      return;
    }

    case "open": {
      const { DEV_BROWSER_INSTALL_HINT, parseCuAction, runOpen, runOpenReal } = await import("./computer-use");
      let opts: { url?: string; deposit: boolean; action?: ReturnType<typeof parseCuAction> };
      try {
        opts = { url: p.values.url, deposit: p.bools.has("deposit"), ...(p.values.action ? { action: parseCuAction(p.values.action) } : {}) };
      } catch (e) {
        fail((e as Error).message);
      }
      if (p.bools.has("real")) {
        let real: Awaited<ReturnType<typeof runOpenReal>>;
        try {
          real = await runOpenReal(annoncesDirOf(p), p.positional[0], opts);
        } catch (e) {
          fail((e as Error).message);
        }
        if (json) process.stdout.write(JSON.stringify(real, null, 2) + "\n");
        else {
          process.stdout.write(`leboncoin: opened ${real.url} in ${real.browser === "default" ? "your default browser" : real.browser}\n`);
          process.stdout.write("  your own browser, no CDP: drive it by computer use (screenshot before each step)\n");
        }
        return;
      }
      const r = await runOpen(annoncesDirOf(p), p.positional[0], opts);
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      else {
        process.stdout.write(`leboncoin: opened ${r.url}\n`);
        process.stdout.write(`  CDP port: ${r.port}\n  endpoint: ${r.endpoint}\n`);
        process.stdout.write(`  the window stays open: attach a driver to it (never let one launch its own browser)\n`);
        if (r.devBrowser.available) process.stdout.write(`  driver → ${r.devBrowser.command}\n`);
        else process.stdout.write(`  ${DEV_BROWSER_INSTALL_HINT}; else use computer use on the window\n`);
      }
      return;
    }

    case "record": {
      const slug = requireSlug(p);
      if (!p.values.url)
        fail(`missing --url <ad url> (e.g. ${shellCommand("leboncoin", "record", slug, "--url", "https://www.leboncoin.fr/ad/informatique/1234567890")})`);
      const { runRecord } = await import("./computer-use");
      let r: Awaited<ReturnType<typeof runRecord>>;
      try {
        r = runRecord(annoncesDirOf(p), slug, { url: p.values.url as string, status: p.values.status });
      } catch (e) {
        fail((e as Error).message);
      }
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      else
        process.stderr.write(`leboncoin: ${slug} → ${r.status} (${r.leboncoin_id}) ${r.leboncoin_url}${r.handoffRemoved ? " — handoff.json removed" : ""}\n`);
      return;
    }

    case "inspect": {
      const slug = requireSlug(p);
      const { runInspect } = await import("./inspect");
      const r = await runInspect(annoncesDirOf(p), slug, {}, {});
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      if (!r.ok) process.exit(2);
      return;
    }

    case "publish": {
      const slug = requireSlug(p);
      const { runPublish } = await import("./publish");
      const r = await runPublish(annoncesDirOf(p), slug, {
        yes: p.bools.has("yes"),
        dryRun: p.bools.has("dry-run"),
        diagnostic: p.bools.has("diagnostic"),
        strict: p.bools.has("strict"),
        screenshot: !p.bools.has("no-screenshot"),
        shots: p.bools.has("shots"),
        timeoutSubmitMs: intOf(p.values["timeout-submit"]),
      });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      else {
        if (r.handoff) process.stderr.write(`leboncoin: handoff → computer use: ${r.handoff} (${shellCommand("leboncoin", "cu-sheet", slug)})\n`);
        if (r.missing && r.missing.length) process.stderr.write(`leboncoin: ask the user about → ${r.missing.join(", ")}\n`);
        for (const w of r.report?.warnings ?? []) process.stderr.write(`leboncoin: note → ${w}\n`);
      }
      if (!r.ok && ["login-required", "not-published", "incomplete", "form-error"].includes(r.reason ?? "")) {
        process.exit(2);
      }
      return;
    }

    case "doctor": {
      const { runDoctor } = await import("./doctor");
      const r = await runDoctor({ slug: p.positional[0], annoncesDir: annoncesDirOf(p), query: p.values.query, out: p.values.out });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      if (!r.ok) process.exit(2);
      return;
    }

    case "login":
    case "auth": {
      const { runAuth } = await import("./auth");
      const r = await runAuth({
        cookiesFile: p.values["cookies-file"],
        out: p.values.out,
        timeoutMs: intOf(p.values["timeout-login"]),
      });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      if (!r.ok) process.exit(2);
      return;
    }

    case "delete": {
      const slug = requireSlug(p);
      const { runDelete } = await import("./delete");
      const r = await runDelete(annoncesDirOf(p), slug, { yes: p.bools.has("yes"), dryRun: p.bools.has("dry-run") });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      if (!r.ok && r.reason !== "dry-run") process.exit(2);
      return;
    }

    case "edit":
    case "renew":
    case "mark-sold":
    case "deactivate":
    case "reactivate": {
      const slug = requireSlug(p);
      const m = await import("./manage");
      const actions = {
        edit: m.runEdit,
        renew: m.runRenew,
        "mark-sold": m.runMarkSold,
        deactivate: m.runDeactivate,
        reactivate: m.runReactivate,
      } as const;
      const r = await actions[p.command as keyof typeof actions](annoncesDirOf(p), slug, {
        yes: p.bools.has("yes"),
        dryRun: p.bools.has("dry-run"),
        screenshot: !p.bools.has("no-screenshot"),
      });
      if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n");
      if (!r.ok && r.reason !== "dry-run") process.exit(2);
      return;
    }
  }
}

// Only run when invoked directly (node scripts/leboncoin.mjs), not when imported
// by tests. Realpath both sides so a symlinked path still matches.
function isInvokedDirectly(): boolean {
  const argv1 = process.argv[1];
  if (argv1 === undefined) return false;
  const modulePath = fileURLToPath(import.meta.url);
  try {
    if (realpathSync(argv1) === realpathSync(modulePath)) return true;
  } catch {
    /* a path may be virtual — fall through */
  }
  return import.meta.url === pathToFileURL(argv1).href;
}

if (isInvokedDirectly()) {
  main().catch((e) => fail((e as Error).message));
}
