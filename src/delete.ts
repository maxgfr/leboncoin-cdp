/**
 * The CDP delete engine. Navigates to the published ad (using its stored
 * leboncoin_id/url), clicks the delete control (ad page, « … » menu, or the ad's
 * card on « mes annonces ») + confirmation, and marks the annonce deleted locally
 * ONLY with proof: a deletion message, or the ad page reloaded and gone. Without
 * proof the result is `unconfirmed` and annonce.md is left untouched.
 * Every click and every proof is tied to that ad's id (ad-scope.ts).
 * Confirms on the terminal unless `--yes`; `--dry-run` only says what it would do.
 *
 * Like publish, the connection and the y/N prompt are injectable so tests run
 * with a fake CDP client, no browser, no stdin.
 */
import path from "node:path";
import { saysGone } from "./ad-scope";
import { ensureLoggedIn } from "./auth";
import type { CDPClient } from "./cdp";
import { isOnCaptcha, waitForCaptchaResolution } from "./captcha";
import { promptYesNo } from "./confirm";
import { logger } from "./logger";
import { type ControlPlace, clickManageControl, confirmIfAsked, describePlace, findManageControl, proveOutcome, targetOf } from "./manage-actions";
import { parseAnnonce, writeAnnonce } from "./markdown";
import { captureScreenshot } from "./screenshot";
import { MANAGE } from "./selectors";

export interface DeleteOptions {
  yes?: boolean;
  /** Find the control and stop: no click, no file written, no question asked. */
  dryRun?: boolean;
}

export interface DeleteDeps {
  connect: (url: string) => Promise<CDPClient>;
  confirm: (question: string) => Promise<boolean>;
}

export interface DeleteResult {
  ok: boolean;
  /** `unconfirmed`: clicked, but no proof the ad is gone — local status unchanged. */
  reason?: "aborted" | "not-published" | "login-required" | "control-not-found" | "unconfirmed" | "dry-run";
  /** dry-run: where the control was found. */
  place?: ControlPlace;
  /** How the deletion was proven (confirmation-text / ad-page-gone). */
  proof?: string;
  previewPng?: string;
}

async function defaultConnect(url: string): Promise<CDPClient> {
  const { connectAndNavigate } = await import("./browser");
  return connectAndNavigate(url);
}

export async function runDelete(annoncesDir: string, slug: string, opts: DeleteOptions = {}, deps: Partial<DeleteDeps> = {}): Promise<DeleteResult> {
  const dir = path.join(annoncesDir, slug);
  const a = parseAnnonce(dir);
  if (a.status !== "published" || !a.leboncoin_id) {
    throw new Error(`annonce "${slug}" is not published (no leboncoin_id) — nothing to delete`);
  }

  const ad = targetOf(a);

  if (!opts.yes && !opts.dryRun) {
    const confirm = deps.confirm ?? promptYesNo;
    const yes = await confirm(`Delete "${a.title}" (${a.leboncoin_url ?? a.leboncoin_id}) from Leboncoin? [y/N] `);
    if (!yes) {
      logger.info("Aborted — nothing deleted.");
      return { ok: false, reason: "aborted" };
    }
  }

  const connect = deps.connect ?? defaultConnect;
  const target = a.leboncoin_url || MANAGE.adUrl(a.leboncoin_id);
  const cdp = await connect(target);
  try {
    if (await isOnCaptcha(cdp)) await waitForCaptchaResolution(cdp);

    // Pre-flight auth check (delete previously did none): a dead session would
    // otherwise just "fail to find the delete control" with no clear reason.
    const auth = await ensureLoggedIn(cdp);
    if (!auth.ok) {
      logger.error("Not logged in to Leboncoin — run `login`, then retry.");
      return { ok: false, reason: "login-required" };
    }

    const notFound = (): DeleteResult => {
      // Don't mark the ad deleted locally when we never even found the control —
      // that would desync local state from a still-live ad.
      logger.error(`No delete control that is certainly this ad's: open « mes annonces » (${MANAGE.listingUrl}) and delete it manually.`);
      return { ok: false, reason: "control-not-found" };
    };
    if (opts.dryRun) {
      const place = await findManageControl(cdp, ad, MANAGE.deleteButton);
      if (!place) return notFound();
      logger.info(`Dry run: would click « Supprimer » on ${describePlace(place)}, for "${a.title}" (${target}). Nothing clicked, nothing written.`);
      return { ok: false, reason: "dry-run", place };
    }

    // An ad page that is already gone (or a URL that never worked) proves nothing later.
    const goneBefore = await saysGone(cdp, ad, MANAGE.goneMarkers);
    const before = await clickManageControl(cdp, ad, MANAGE.deleteButton, { markers: MANAGE.deletedMarkers });
    if (!before) return notFound();
    const confirmed = await confirmIfAsked(cdp, ad, MANAGE.confirmButton, before);
    if (confirmed === "refused") logger.warn("A dialog opened, but nothing ties it to this ad: it was not confirmed.");

    // Proof first: a deletion message, else re-open the ad page and require it to be gone.
    const reload = goneBefore ? {} : { reloadUrl: target, goneMarkers: MANAGE.goneMarkers };
    const proof = await proveOutcome(cdp, ad, { markers: MANAGE.deletedMarkers, ...reload }, before);
    if (!proof) {
      const png = path.join(dir, "delete-unconfirmed.png");
      const previewPng = (await captureScreenshot(cdp, png)) ? png : undefined;
      logger.warn(`Clicked delete, but Leboncoin showed no proof the ad is gone — "${slug}" stays "published" locally. Check ${previewPng ?? "the browser"}.`);
      return { ok: false, reason: "unconfirmed", previewPng };
    }

    a.status = "deleted";
    a.deleted_at = new Date().toISOString();
    writeAnnonce(dir, a);
    logger.success(`Leboncoin confirmed the deletion of "${slug}" (${proof}) — marked deleted locally.`);
    return { ok: true, proof };
  } finally {
    cdp.disconnect();
  }
}
