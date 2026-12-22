/**
 * Shared, site-agnostic building blocks for the listing-management commands
 * (delete / mark-sold / deactivate / reactivate / renew / edit):
 *  - find a control on the ad page, inside an overflow « … » menu, or in the
 *    ad's own card on « mes annonces »;
 *  - confirm in the dialog that click opened, when it is about the target;
 *  - PROVE the outcome before any local state changes (a confirmation text, the
 *    ad page being gone, or the opposite control appearing).
 * All of it is tied to the targeted listing by ad-scope.ts: a page can show other
 * listings with the very same buttons.
 */
import {
  type AdTarget,
  type Confirmation,
  type PageBefore,
  type ScopedClick,
  type Watch,
  clickInOpenedMenu,
  clickOwnControl,
  confirmOwnDialog,
  hasOwnControl,
  ownProof,
  saysGone,
} from "./ad-scope";
import type { CDPClient } from "./cdp";
import { clickButton } from "./deposit-form";
import { type ButtonSelector, MANAGE } from "./selectors";
import type { Annonce } from "./types";
import { delay } from "./utils";

/** Navigate the current tab and give the SPA time to render. False when the browser could not load the page. */
export async function navigate(cdp: CDPClient, url: string, settleMs = 3_000): Promise<boolean> {
  await cdp.send("Page.enable").catch(() => {});
  const loaded = await cdp
    .send("Page.navigate", { url })
    .then((r) => !r?.errorText)
    .catch(() => false);
  await delay(settleMs);
  return loaded;
}

/** The numeric id at the end of an ad URL (`/ad/<category>/<id>`, `/ad/<id>`, `<id>.htm`), or null. */
function idInAdUrl(url: string): string | null {
  return url.match(/\/ad\/(?:[^/?#]+\/)?(\d+)(?:\.htm)?(?:[/?#]|$)/)?.[1] ?? url.match(/\/(\d+)\.htm(?:[?#]|$)/)?.[1] ?? null;
}

/**
 * The listing an annonce points at. Throws when annonce.md names two different ones
 * (leboncoin_id and leboncoin_url): acting on either could hit the wrong ad.
 */
export function targetOf(a: Annonce): AdTarget {
  const id = a.leboncoin_id ?? "";
  if (!/^\d+$/.test(id)) throw new Error(`annonce "${a.slug}": leboncoin_id "${id}" is not a Leboncoin ad id (digits only)`);
  const other = a.leboncoin_url ? idInAdUrl(a.leboncoin_url) : null;
  if (other && other !== id) {
    throw new Error(`annonce "${a.slug}": leboncoin_id (${id}) and leboncoin_url (${other}) name two different ads. Fix annonce.md first: nothing was done.`);
  }
  return { id, title: a.title };
}

/** Click `button` in the target's own card (or on its own page). Never page-wide. */
export async function clickInAdCard(cdp: CDPClient, target: AdTarget, button: ButtonSelector, watch?: Watch): Promise<boolean> {
  return (await clickOwnControl(cdp, target, button, watch)).clicked;
}

/** The target's control on the current page, directly or behind its « … » menu. */
async function clickHere(cdp: CDPClient, target: AdTarget, button: ButtonSelector, watch: Watch): Promise<ScopedClick> {
  const direct = await clickOwnControl(cdp, target, button, watch);
  if (direct.clicked) return direct;
  const menu = await clickOwnControl(cdp, target, MANAGE.overflowMenu);
  if (!menu.clicked || !menu.before) return direct;
  await delay(600);
  const item = await clickInOpenedMenu(cdp, target, button, menu.before, watch);
  if (item.clicked) return item;
  // Some menus have no role at all: their items then show up inside the card.
  return clickOwnControl(cdp, target, button, watch);
}

/**
 * Find and click a management control for an ad: on its own page, then in its OWN
 * card on « mes annonces », each time directly or behind the « … » menu. Null when
 * no control can be tied to the ad with certainty: nothing was clicked then.
 */
export async function clickManageControl(cdp: CDPClient, target: AdTarget, button: ButtonSelector, watch: Watch = {}): Promise<PageBefore | null> {
  const onPage = await clickHere(cdp, target, button, watch);
  if (onPage.clicked) return onPage.before ?? null;
  await navigate(cdp, MANAGE.listingUrl);
  // The ad is under « En ligne » (the default tab) or « Expirées ».
  for (const tab of [null, ...MANAGE.listingTabs]) {
    if (tab) {
      if (!(await clickButton(cdp, tab))) continue;
      await delay(1_500);
    }
    const inList = await clickHere(cdp, target, button, watch);
    if (inList.clicked) return inList.before ?? null;
  }
  return null;
}

export type ControlPlace = "ad-page" | "ad-page-menu" | "my-ads" | "my-ads-menu";

/**
 * `--dry-run`: where clickManageControl would act, found without a single click (so
 * a menu is not opened, and only the default tab of « mes annonces » is read).
 */
export async function findManageControl(cdp: CDPClient, target: AdTarget, button: ButtonSelector): Promise<ControlPlace | null> {
  if (await hasOwnControl(cdp, target, button)) return "ad-page";
  const menuOnPage = await hasOwnControl(cdp, target, MANAGE.overflowMenu);
  if (menuOnPage) return "ad-page-menu";
  await navigate(cdp, MANAGE.listingUrl);
  if (await hasOwnControl(cdp, target, button)) return "my-ads";
  return (await hasOwnControl(cdp, target, MANAGE.overflowMenu)) ? "my-ads-menu" : null;
}

/** What a dry run says about the place it found. */
export function describePlace(place: ControlPlace): string {
  const where = place.startsWith("ad-page") ? "the ad's own page" : "the ad's card on « mes annonces »";
  return place.endsWith("-menu") ? `the « … » menu of ${where} (not opened: whether it holds the control is not checked)` : where;
}

/** Click the confirmation control if our click opened a dialog about the target (optional step). */
export async function confirmIfAsked(cdp: CDPClient, target: AdTarget, confirm: ButtonSelector, before: PageBefore, waitMs = 1_500): Promise<Confirmation> {
  await delay(waitMs);
  const r = await confirmOwnDialog(cdp, target, confirm, before);
  if (r === "clicked") await delay(waitMs);
  return r;
}

export interface OutcomeProof {
  /** Whole-phrase page markers proving the action happened. */
  markers: string[];
  /** A control that only exists once the action happened (e.g. « Réactiver » after a pause). */
  flippedTo?: ButtonSelector;
  /** The control we clicked: still offered = nothing flipped. */
  control?: ButtonSelector;
  /** Re-open this URL and look for `goneMarkers` (delete: the ad page must be gone). */
  reloadUrl?: string;
  goneMarkers?: string[];
}

/** Evidence that the site performed the action on the target, or null (= unconfirmed: do NOT change local state). */
export async function proveOutcome(cdp: CDPClient, target: AdTarget, proof: OutcomeProof, before: PageBefore): Promise<string | null> {
  const shown = await ownProof(cdp, target, proof, before);
  if (shown) return shown;
  if (proof.reloadUrl && proof.goneMarkers?.length) {
    if ((await navigate(cdp, proof.reloadUrl)) && (await saysGone(cdp, target, proof.goneMarkers))) return "ad-page-gone";
  }
  return null;
}
