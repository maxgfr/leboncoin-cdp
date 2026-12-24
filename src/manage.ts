/**
 * Listing-lifecycle engine: edit / renew (bump) / mark-sold / deactivate /
 * reactivate. Each is a thin CDP click-flow mirroring delete.ts — connect to the
 * ad, run the same pre-flight auth check, find the control (ad page, « … » menu,
 * or the ad's card on « mes annonces »), confirm if asked, then transition the
 * local status ONLY when the site proves it happened (confirmation text or the
 * opposite control appearing). Otherwise the result is `unconfirmed` and
 * annonce.md is left untouched, with a screenshot to look at.
 *
 * `edit` re-opens the modify form and drives it with the same wizard as publish
 * (deposit-wizard.ts), leaving the human to save unless --yes.
 *
 * Connection + the y/N prompt are injectable so tests run with a fake CDP client,
 * no browser, no stdin. Every write action confirms (unless --yes) and logs a ToS
 * reminder — the deliberate, overridable guardrail against mass-posting.
 */
import path from "node:path";
import { ensureLoggedIn } from "./auth";
import { isOnCaptcha, waitForCaptchaResolution } from "./captcha";
import type { CDPClient } from "./cdp";
import { type AdTarget, pageMayBeTarget } from "./ad-scope";
import { clickButton, hasButton } from "./deposit-form";
import { promptYesNo } from "./confirm";
import { logger } from "./logger";
import {
  type ControlPlace,
  type OutcomeProof,
  clickManageControl,
  confirmIfAsked,
  describePlace,
  findManageControl,
  proveOutcome,
  targetOf,
} from "./manage-actions";
import { type AnnonceState, parseAnnonce, updateAnnonce } from "./markdown";
import { fillForm } from "./publish";
import { readFormError } from "./readiness";
import { captureScreenshot } from "./screenshot";
import { type ButtonSelector, DEPOSIT, MANAGE } from "./selectors";
import type { Annonce, AnnonceStatus } from "./types";
import { delay } from "./utils";
import { requireFinishedDescription } from "./validate";

const TOS_REMINDER = "Reminder: automating a real account may breach Leboncoin's ToS — pace your actions and don't mass-post.";

export interface ManageOptions {
  yes?: boolean;
  /** Find the control and stop: no click, no field filled, no file written, no question asked. */
  dryRun?: boolean;
  /** edit only: capture an edit-preview screenshot (default true). */
  screenshot?: boolean;
}

export interface ManageDeps {
  connect: (url: string) => Promise<CDPClient>;
  confirm: (question: string) => Promise<boolean>;
}

export interface ManageResult {
  ok: boolean;
  /** `unconfirmed`: the control was clicked but the site showed no proof — local status unchanged. */
  reason?: "aborted" | "login-required" | "action-failed" | "unconfirmed" | "dry-run";
  /** dry-run: where the control was found. */
  place?: ControlPlace;
  /** How the outcome was proven (confirmation-text / control-flipped / ad-page-gone). */
  proof?: string;
  previewPng?: string;
  /** edit: required fields the agent should ask the user about. */
  missing?: string[];
}

async function defaultConnect(url: string): Promise<CDPClient> {
  const { connectAndNavigate } = await import("./browser");
  return connectAndNavigate(url);
}

interface ActionConfig {
  validate?: (a: Annonce) => void;
  /** Statuses the annonce must be in for this action. */
  allow: AnnonceStatus[];
  /** Confirmation question (omit to skip the prompt — e.g. semi-auto edit). */
  confirm?: (a: Annonce) => string;
  /** The control this action clicks first (what --dry-run looks for). */
  button: ButtonSelector;
}

/** Shared preamble: parse, status guard, confirm, connect, captcha, auth → stage (a dry run ends here). */
async function withAd(
  annoncesDir: string,
  slug: string,
  opts: ManageOptions,
  deps: Partial<ManageDeps>,
  cfg: ActionConfig,
  stage: (cdp: CDPClient, a: Annonce, dir: string, ad: AdTarget) => Promise<ManageResult>,
): Promise<ManageResult> {
  const dir = path.join(annoncesDir, slug);
  const a = parseAnnonce(dir);
  if (!a.leboncoin_id) throw new Error(`annonce "${slug}" has no leboncoin_id — it was never published`);
  if (!cfg.allow.includes(a.status)) throw new Error(`annonce "${slug}" is "${a.status}" — expected ${cfg.allow.join(" or ")}`);

  const ad = targetOf(a);

  cfg.validate?.(a);
  if (cfg.confirm && !opts.yes && !opts.dryRun) {
    const ask = deps.confirm ?? promptYesNo;
    if (!(await ask(cfg.confirm(a)))) {
      logger.info("Aborted — nothing changed.");
      return { ok: false, reason: "aborted" };
    }
  }

  if (!opts.dryRun) logger.warn(TOS_REMINDER);
  const connect = deps.connect ?? defaultConnect;
  const cdp = await connect(a.leboncoin_url || MANAGE.adUrl(a.leboncoin_id));
  try {
    if (await isOnCaptcha(cdp)) await waitForCaptchaResolution(cdp);
    const auth = await ensureLoggedIn(cdp);
    if (!auth.ok) {
      logger.error("Not logged in to Leboncoin — run `login`, then retry.");
      return { ok: false, reason: "login-required" };
    }
    if (opts.dryRun) {
      const place = await findManageControl(cdp, ad, cfg.button);
      if (!place) {
        logger.error(`No « ${cfg.button.textCandidates[0]} » control that is certainly this ad's: do it manually in « mes annonces » (${MANAGE.listingUrl}).`);
        return { ok: false, reason: "action-failed" };
      }
      logger.info(
        `Dry run: would click « ${cfg.button.textCandidates[0]} » on ${describePlace(place)}, for "${a.title}" (${ad.id}). Nothing clicked, nothing written.`,
      );
      return { ok: false, reason: "dry-run", place };
    }
    return await stage(cdp, a, dir, ad);
  } finally {
    cdp.disconnect();
  }
}

/**
 * Click a lifecycle control, confirm if asked, then require PROOF. On proof,
 * `changes` are written to annonce.md; otherwise nothing changes.
 */
async function lifecycle(
  cdp: CDPClient,
  a: Annonce,
  dir: string,
  ad: AdTarget,
  label: string,
  button: ButtonSelector,
  proof: OutcomeProof,
  changes: () => Partial<AnnonceState>,
): Promise<ManageResult> {
  // Never transition local status when the control wasn't found — that would
  // desync local state from a still-published ad.
  const before = await clickManageControl(cdp, ad, button, proof);
  if (!before) {
    logger.error(`${label}: no control that is certainly this ad's — do it manually in « mes annonces » (${MANAGE.listingUrl}).`);
    return { ok: false, reason: "action-failed" };
  }
  if ((await confirmIfAsked(cdp, ad, MANAGE.manageConfirmButton, before)) === "refused") {
    logger.warn(`${label}: a dialog opened, but nothing ties it to this ad: it was not confirmed.`);
  }
  const how = await proveOutcome(cdp, ad, { ...proof, control: button }, before);
  if (!how) {
    const png = path.join(dir, "manage-unconfirmed.png");
    const previewPng = (await captureScreenshot(cdp, png)) ? png : undefined;
    logger.warn(`${label}: clicked, but Leboncoin showed no confirmation — local status left as "${a.status}". Check ${previewPng ?? "the browser"}.`);
    return { ok: false, reason: "unconfirmed", previewPng };
  }
  updateAnnonce(dir, changes());
  logger.success(`${label}: confirmed by Leboncoin (${how}).`);
  return { ok: true, proof: how };
}

export async function runMarkSold(annoncesDir: string, slug: string, opts: ManageOptions = {}, deps: Partial<ManageDeps> = {}): Promise<ManageResult> {
  return withAd(
    annoncesDir,
    slug,
    opts,
    deps,
    { allow: ["published", "paused"], button: MANAGE.markSoldButton, confirm: (a) => `Mark "${a.title}" as sold on Leboncoin? [y/N] ` },
    (cdp, a, dir, ad) =>
      lifecycle(cdp, a, dir, ad, "Mark-sold", MANAGE.markSoldButton, { markers: MANAGE.soldMarkers }, () => ({
        status: "sold",
        sold_at: new Date().toISOString(),
      })),
  );
}

export async function runRenew(annoncesDir: string, slug: string, opts: ManageOptions = {}, deps: Partial<ManageDeps> = {}): Promise<ManageResult> {
  return withAd(
    annoncesDir,
    slug,
    opts,
    deps,
    { allow: ["published"], button: MANAGE.renewButton, confirm: (a) => `Renew / bump "${a.title}" on Leboncoin? [y/N] ` },
    async (cdp, _a, _dir, ad) => {
      const before = await clickManageControl(cdp, ad, MANAGE.renewButton);
      if (!before) {
        logger.warn("No renew control that is certainly this ad's — bump it manually in « mes annonces ».");
        return { ok: false, reason: "action-failed" };
      }
      if ((await confirmIfAsked(cdp, ad, MANAGE.manageConfirmButton, before)) === "refused") {
        logger.warn("Renew: a dialog opened, but nothing ties it to this ad: it was not confirmed. Finish or cancel it in the browser.");
        return { ok: false, reason: "unconfirmed" };
      }
      logger.success(`Requested a bump for "${slug}" (status unchanged — a bump may lead to a paid option page: finish or cancel it in the browser).`);
      return { ok: true };
    },
  );
}

export async function runDeactivate(annoncesDir: string, slug: string, opts: ManageOptions = {}, deps: Partial<ManageDeps> = {}): Promise<ManageResult> {
  return withAd(
    annoncesDir,
    slug,
    opts,
    deps,
    { allow: ["published"], button: MANAGE.deactivateButton, confirm: (a) => `Deactivate (pause) "${a.title}"? [y/N] ` },
    (cdp, a, dir, ad) =>
      lifecycle(cdp, a, dir, ad, "Deactivate", MANAGE.deactivateButton, { markers: MANAGE.pausedMarkers, flippedTo: MANAGE.reactivateButton }, () => ({
        status: "paused",
        paused_at: new Date().toISOString(),
      })),
  );
}

export async function runReactivate(annoncesDir: string, slug: string, opts: ManageOptions = {}, deps: Partial<ManageDeps> = {}): Promise<ManageResult> {
  return withAd(
    annoncesDir,
    slug,
    opts,
    deps,
    { allow: ["paused"], button: MANAGE.reactivateButton, confirm: (a) => `Reactivate "${a.title}"? [y/N] ` },
    (cdp, a, dir, ad) =>
      lifecycle(cdp, a, dir, ad, "Reactivate", MANAGE.reactivateButton, { markers: MANAGE.reactivatedMarkers, flippedTo: MANAGE.deactivateButton }, () => ({
        status: "published",
        paused_at: undefined,
      })),
  );
}

export async function runEdit(annoncesDir: string, slug: string, opts: ManageOptions = {}, deps: Partial<ManageDeps> = {}): Promise<ManageResult> {
  // No confirm: semi-auto edit prefills the modify form and lets the human save.
  return withAd(
    annoncesDir,
    slug,
    opts,
    deps,
    { allow: ["published", "paused"], button: MANAGE.editButton, validate: requireFinishedDescription },
    async (cdp, a, dir, ad) => {
      // Bail before filling if the modify form never opened — otherwise we'd fill
      // the (still-showing) ad view page and falsely report success.
      if (!(await clickManageControl(cdp, ad, MANAGE.editButton))) {
        logger.error("No edit control that is certainly this ad's — open the ad and click « Modifier » manually.");
        return { ok: false, reason: "action-failed" };
      }
      await delay(2_000);
      if (!(await pageMayBeTarget(cdp, ad))) {
        logger.error("The page that opened is another ad's — nothing was filled. Open the ad and click « Modifier » manually.");
        return { ok: false, reason: "action-failed" };
      }
      // Same wizard as publish; photos are NOT re-uploaded (they are already on the ad).
      const report = await fillForm(cdp, a, [], undefined, { edit: true, finalButtons: [MANAGE.saveButton, DEPOSIT.publishButton] });

      let previewPng: string | undefined;
      if (opts.screenshot !== false) {
        const png = path.join(dir, "edit-preview.png");
        if (await captureScreenshot(cdp, png)) previewPng = png;
      }
      if (report.missing.length) logger.warn(`Check before saving: ${report.missing.join(", ")}`);
      for (const w of report.warnings ?? []) logger.warn(w);

      if (opts.yes) {
        if (report.wizard?.stop !== "final") {
          logger.error(`The edit form did not reach its last step (${report.wizard?.stop}) — review it and save yourself.`);
          return { ok: false, reason: "action-failed", previewPng, missing: report.missing };
        }
        if (!(await pageMayBeTarget(cdp, ad))) {
          logger.error("The browser moved to another ad's page — nothing was saved.");
          return { ok: false, reason: "action-failed", previewPng, missing: report.missing };
        }
        // An amount the form did not take back whole would put the ad online at another price.
        if (!report.fields.some((f) => f.field === "price" && f.filled)) {
          logger.error(`The price (${a.price} €) is not confirmed on the form — nothing was saved.`);
          return { ok: false, reason: "action-failed", previewPng, missing: report.missing };
        }
        const save = (await hasButton(cdp, MANAGE.saveButton)) ? MANAGE.saveButton : DEPOSIT.nextButton;
        if (!(await clickButton(cdp, save))) {
          logger.error("Save control not found — review the prefilled form and click « Enregistrer » yourself.");
          return { ok: false, reason: "action-failed", previewPng, missing: report.missing };
        }
        await delay(1_500);
        const err = await readFormError(cdp);
        if (err) {
          logger.error(`Leboncoin rejected the changes: ${err}`);
          return { ok: false, reason: "action-failed", previewPng, missing: report.missing };
        }
        logger.success(`Submitted edits for "${slug}" (no proof is read back: check the ad page).`);
      } else {
        logger.warn("Edit form prefilled. Review it and click « Enregistrer » / « Mettre à jour » yourself.");
      }
      return { ok: true, previewPng, missing: report.missing };
    },
  );
}
