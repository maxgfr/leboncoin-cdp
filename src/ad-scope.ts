/**
 * Which listing does this control, dialog or message belong to?
 *
 * Every page the management commands touch can show several listings at once: the
 * « Mes annonces » list, but also the « similar ads » and « other ads of this
 * seller » blocks of an ad page. A button text (« Supprimer ») or a sentence (« est
 * en pause ») is therefore never enough. Everything here is tied to the id of the
 * targeted listing, read from the page URL and from the links of each card:
 *
 *  - a control counts when it sits in the target's own card, or on the target's own
 *    ad page outside every other listing's card. Two equally good candidates there,
 *    or a layout where the cards cannot be told apart, means no candidate at all;
 *  - a menu or a dialog counts when it was not on screen before our click, so our
 *    click on the target opened it, and it does not name or link another listing;
 *  - a sentence or a flipped control is a proof only when it was not there before
 *    our click and sits outside every other listing's card.
 *
 * Any doubt is a no: nothing is clicked, nothing is taken as proven.
 */
import type { CDPClient } from "./cdp";
import { NORM_JS, VISIBLE_JS } from "./deposit-form";
import { type ButtonSelector, MANAGE } from "./selectors";

export interface AdTarget {
  /** The numeric Leboncoin id (list_id). */
  id: string;
  title: string;
}

/** What the page showed just before the click: later evidence must be new compared to it. */
export interface PageBefore {
  /** Text of every menu / dialog already open. */
  popups: string[];
  /** Titles of the other listings on the page. */
  others: string[];
  /** Names the target goes by on the page (its title in annonce.md, its heading, its link). */
  own: string[];
  /** How many times a success sentence was already shown. */
  hits: number;
  /** The control that proves success was already offered for the target. */
  flipped: boolean;
}

export interface ScopedClick {
  clicked: boolean;
  /** Several equally good controls and no way to tell which one is the target's. */
  ambiguous?: boolean;
  before?: PageBefore;
}

/** What to watch for around a click (see PageBefore). */
export interface Watch {
  markers?: string[];
  flippedTo?: ButtonSelector;
}

/** The in-page library every probe below starts with. Self-contained, never throws on odd markup. */
function scopeJs(target: AdTarget): string {
  return `
  /* ad-scope */
  const norm = ${NORM_JS};
  const visible = ${VISIBLE_JS};
  const ID = ${JSON.stringify(target.id)};
  const TITLE = norm(${JSON.stringify(target.title)});
  const NEVER = ${JSON.stringify(MANAGE.neverClick)}.map(norm);
  const FILLER = new Set('l la le les cette mon ma mes votre vos annonce annonces de du des d pour sur a'.split(' '));
  const VAGUE = new Set('voir plus en savoir detail details photo photos'.split(' '));
  const POPUP = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]';
  const DIALOG = '[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]';
  const LIVE = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]';
  const ITEM = 'li, article, tr, [role="listitem"], [role="article"], [role="row"]';
  const CONTROL = 'button, a, [role="button"], [role="menuitem"], input[type="submit"], input[type="button"]';
  const uniq = (list) => Array.from(new Set(list));
  const raw = (el) => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
  const pad = (s) => ' ' + s + ' ';
  const has = (t, x) => !!x && pad(t).includes(pad(x));

  /** The ad id a Leboncoin URL points at (exact path segment or parameter, never a substring), else ''. */
  const adId = (href) => {
    let u;
    try { u = new URL(href, location.href); } catch (e) { return ''; }
    if (!/^https?:$/.test(u.protocol) || !(u.host === location.host || /(^|\\.)leboncoin\\.fr$/.test(u.hostname))) return '';
    const parts = u.pathname.split('/').filter(Boolean);
    let own = '';
    for (let i = parts.length - 1; i >= 0; i--) {
      const m = parts[i].match(/^(\\d+)(\\.htm)?$/);
      if (!m) continue;
      if (m[2] || (parts[0] === 'ad' && i > 0)) return m[1];
      if (m[1] === ID) own = ID;
    }
    for (const [k, v] of u.searchParams) {
      if (/^(listing|list|ad)_?id$/i.test(k) && /^\\d+$/.test(v)) return v;
      if (v === ID) own = ID;
    }
    return own;
  };
  const here = adId(location.href);
  const links = Array.from(document.querySelectorAll('a[href]')).map((el) => ({ el, id: adId(el.getAttribute('href')) })).filter((l) => l.id);
  const mixed = (e) => new Set(links.filter((l) => e.contains(l.el)).map((l) => l.id)).size > 1;
  const isNever = (e) => [norm(raw(e)), norm(e.getAttribute('aria-label'))].some((t) => t && NEVER.some((x) => t.includes(x)));
  const bulk = Array.from(document.querySelectorAll('input, button, label, [role="checkbox"], [role="button"]')).filter(isNever);
  // The page itself, not one card of it: headings, tabs, the search box, the « select every ad » bar.
  const isPage = (e) => e.matches('body, main, [role="main"]') || !!e.querySelector('h1, [role="tablist"], input[type="search"]') || bulk.some((b) => e.contains(b));

  // The other listings' cards, as large as possible; where one has no boundary of its own, its whole surroundings are off limits.
  const foreign = [];
  const unclear = [];
  for (const l of links) {
    if (l.id === ID) continue;
    let e = l.el;
    while (e.parentElement && !isPage(e.parentElement) && !mixed(e.parentElement)) e = e.parentElement;
    if (e === l.el) unclear.push(e.parentElement || e);
    foreign.push(e);
  }
  // The target's own card, as small as possible.
  let cards = [];
  for (const l of links) {
    if (l.id !== ID) continue;
    let card = null;
    for (let e = l.el.parentElement; e && !isPage(e) && !mixed(e); e = e.parentElement) if (e.matches(ITEM)) card = e;
    for (let e = l.el.parentElement; !card && e && !isPage(e) && !mixed(e); e = e.parentElement) if (e.querySelector('button, [role="button"]')) card = e;
    if (card) cards.push(card);
  }
  cards = uniq(cards).filter((c, i, all) => !all.some((o) => o !== c && o.contains(c)));
  const inCard = (el) => cards.some((c) => c.contains(el));
  const offLimits = (el) => foreign.some((f) => f.contains(el)) || (!inCard(el) && unclear.some((u) => u.contains(el)));

  const names = (el) => [norm(raw(el) || el.value), norm(el.getAttribute('aria-label'))].filter(Boolean);
  const enabled = (el) => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !isNever(el);
  const titleWords = new Set(TITLE.split(' ').concat(ID));
  /** Exact label, or the label followed by nothing but the listing (« Supprimer l'annonce MacBook Air »). */
  const rank = (el, wanted) => {
    let best = 0;
    wanted.forEach((w, i) => {
      for (const t of names(el)) {
        if (t === w) best = Math.max(best, 2000 - i);
        else if (t.startsWith(w + ' ') && t.slice(w.length + 1).split(' ').every((x) => FILLER.has(x) || titleWords.has(x))) best = Math.max(best, 1000 - i);
      }
    });
    return best;
  };
  /** Every best match among \`els\` (nested duplicates folded): text first, then the CSS fallbacks. */
  const pick = (els, btn, css) => {
    const wanted = btn.textCandidates.map(norm).filter(Boolean);
    const usable = els.filter(enabled);
    const scored = usable.map((el) => ({ el, s: rank(el, wanted) })).filter((x) => x.s);
    const top = Math.max(0, ...scored.map((x) => x.s));
    let out = scored.filter((x) => x.s === top).map((x) => x.el);
    if (!out.length && css) {
      const words = new Set(wanted.join(' ').split(' '));
      for (const sel of btn.css) {
        out = usable.filter((el) => {
          try { if (!el.matches(sel)) return false; } catch (e) { return false; }
          // A selector on the label only finds what the label says: « Mettre la vidéo en pause » is not « Pause ».
          return !/aria-label/.test(sel) || names(el).every((t) => t.split(' ').every((x) => words.has(x) || FILLER.has(x) || titleWords.has(x)));
        });
        if (out.length) break;
      }
    }
    return out.filter((el) => !out.some((o) => o !== el && el.contains(o)));
  };
  const controls = (root) => Array.from(root.querySelectorAll(CONTROL));
  const siteChrome = (el) => {
    const c = el.closest('header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]');
    return !!c && !c.closest('main, article, [role="main"]');
  };
  /** The control for \`btn\` that acts on the target, and on nothing else. */
  const resolve = (btn, css) => {
    for (const c of cards) {
      const own = pick(controls(c), btn, css);
      if (own.length) return { el: own[0] };
    }
    if (here !== ID) return { el: null };
    const page = pick(controls(document.body).filter((el) => !offLimits(el) && !siteChrome(el) && !el.closest(POPUP)), btn, css);
    return page.length === 1 ? { el: page[0] } : { el: null, ambiguous: page.length > 1 };
  };

  const popups = (sel) => {
    const open = Array.from(document.querySelectorAll(sel || POPUP)).filter(visible);
    return open.filter((p) => !open.some((o) => o !== p && o.contains(p)));
  };
  const sign = (el) => norm(raw(el)).slice(0, 600);
  const fresh = (before, sel) => popups(sel).filter((p) => !p.hasAttribute('data-lbc-seen') && !before.popups.includes(sign(p)));
  /** Does this block talk about another listing? (its link, its title, or a quoted name that is not the target's) */
  const namesOther = (el, before) => {
    if (links.some((l) => l.id !== ID && el.contains(l.el))) return true;
    const text = raw(el);
    const t = norm(text);
    // « iPhone 15 Pro » contains « iPhone 15 »: the longer name is the one the text uses.
    if (!has(t, ID) && before.others.some((o) => has(t, o) && before.own.some((w) => has(o, w)))) return true;
    if (before.own.some((o) => has(t, o)) || has(t, ID)) return false;
    if (before.others.some((o) => has(t, o))) return true;
    const labels = controls(el).flatMap(names);
    for (const m of text.matchAll(/[«“"]\\s*([^«»“”"]{3,}?)\\s*[»”"]/g)) {
      const q = norm(m[1]);
      if (q && !labels.includes(q) && !before.own.some((o) => o.startsWith(q))) return true;
    }
    return false;
  };
  /** The innermost visible elements saying one of \`markers\`, outside other listings' cards and controls. */
  const say = (markers) => {
    const wanted = markers.map(norm).filter(Boolean);
    const says = (el) => { const t = norm(raw(el)); return wanted.some((m) => has(t, m)); };
    const walk = (el) => {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName) || !says(el)) return [];
      const inner = Array.from(el.children).filter(says);
      if (inner.length) return inner.flatMap(walk);
      if (!visible(el) || el.closest(CONTROL) || offLimits(el)) return [];
      // On a page that is not the target's own, a list item we cannot name may be another listing.
      if (here !== ID && el.closest(ITEM) && !inCard(el) && !el.closest(LIVE)) return [];
      return [el];
    };
    return walk(document.body);
  };
  const telling = (t) => t.length >= 4 && t.split(' ').some((x) => !FILLER.has(x) && !VAGUE.has(x));
  const snapshot = (watch) => {
    const others = links.filter((l) => l.id !== ID).map((l) => norm(raw(l.el)))
      .concat(foreign.flatMap((f) => Array.from(f.querySelectorAll('h2, h3, h4')).map((h) => norm(raw(h)))));
    const own = links.filter((l) => l.id === ID).map((l) => norm(raw(l.el)));
    if (here === ID) own.push(...Array.from(document.querySelectorAll('h1')).map((h) => norm(raw(h))));
    const mine = uniq([TITLE].concat(own)).filter(telling);
    const hits = say(watch.markers || []);
    const before = {
      popups: popups().map(sign),
      own: mine,
      others: uniq(others).filter((o) => telling(o) && !mine.includes(o)),
      hits: hits.length,
      flipped: watch.flippedTo ? !!resolve(watch.flippedTo, false).el : false,
    };
    popups().forEach((p) => p.setAttribute('data-lbc-seen', '1'));
    hits.forEach((h) => h.setAttribute('data-lbc-seen', '1'));
    return before;
  };
`;
}

async function probe<T>(cdp: CDPClient, target: AdTarget, body: string, fallback: T): Promise<T> {
  return cdp
    .evaluate<T>(`(() => {${scopeJs(target)}${body}})()`, false)
    .then((r) => r ?? fallback)
    .catch(() => fallback);
}

/** Is there exactly one control for `button` that acts on the target? Read-only: clicks and marks nothing. */
export async function hasOwnControl(cdp: CDPClient, target: AdTarget, button: ButtonSelector): Promise<boolean> {
  return probe(cdp, target, `return !!resolve(${JSON.stringify(button)}, true).el;`, false);
}

/** Click the target's own `button` on the current page, and tell what the page showed just before. */
export async function clickOwnControl(cdp: CDPClient, target: AdTarget, button: ButtonSelector, watch: Watch = {}): Promise<ScopedClick> {
  return probe<ScopedClick>(
    cdp,
    target,
    `const r = resolve(${JSON.stringify(button)}, true);
     if (!r.el) return { clicked: false, ambiguous: !!r.ambiguous };
     const before = snapshot(${JSON.stringify(watch)});
     r.el.click();
     return { clicked: true, before };`,
    { clicked: false },
  );
}

/** Click `button` in the menu our previous click on the target opened (exactly one new popup, or nothing). */
export async function clickInOpenedMenu(cdp: CDPClient, target: AdTarget, button: ButtonSelector, opened: PageBefore, watch: Watch = {}): Promise<ScopedClick> {
  return probe<ScopedClick>(
    cdp,
    target,
    `const opened = ${JSON.stringify(opened)};
     if (here && here !== ID) return { clicked: false };
     const menus = fresh(opened);
     if (menus.length > 1) return { clicked: false, ambiguous: true };
     const root = menus[0];
     if (!root || namesOther(root, opened)) return { clicked: false };
     const el = pick(controls(root).concat(Array.from(root.querySelectorAll('[role="option"]'))), ${JSON.stringify(button)}, true)[0];
     if (!el) return { clicked: false };
     const before = snapshot(${JSON.stringify(watch)});
     before.own = opened.own.concat(before.own);
     before.others = opened.others.concat(before.others);
     el.click();
     return { clicked: true, before };`,
    { clicked: false },
  );
}

/**
 * `clicked`: confirmed in the dialog our click opened. `none`: no new dialog asks
 * anything. `refused`: a dialog did open, but it cannot be tied to the target.
 */
export type Confirmation = "clicked" | "none" | "refused";

export async function confirmOwnDialog(cdp: CDPClient, target: AdTarget, confirm: ButtonSelector, before: PageBefore): Promise<Confirmation> {
  return probe<Confirmation>(
    cdp,
    target,
    `const before = ${JSON.stringify(before)};
     const dialogs = fresh(before, DIALOG);
     if (!dialogs.length) return 'none';
     if (dialogs.length > 1 || (here && here !== ID) || namesOther(dialogs[0], before)) return 'refused';
     const el = pick(controls(dialogs[0]), ${JSON.stringify(confirm)}, true)[0];
     if (!el) return 'none';
     el.click();
     return 'clicked';`,
    "none",
  );
}

/** The success sentence, or the opposite control, that appeared for the target after our click. */
export async function ownProof(
  cdp: CDPClient,
  target: AdTarget,
  proof: { markers: string[]; flippedTo?: ButtonSelector; control?: ButtonSelector },
  before: PageBefore,
): Promise<"confirmation-text" | "control-flipped" | null> {
  return probe<"confirmation-text" | "control-flipped" | null>(
    cdp,
    target,
    `const before = ${JSON.stringify(before)}, proof = ${JSON.stringify(proof)};
     if (here && here !== ID) return null;
     const hits = say(proof.markers);
     if (hits.length > before.hits && hits.some((h) => !h.hasAttribute('data-lbc-seen') && !namesOther(h.closest(LIVE) || h.closest(DIALOG) || h, before))) return 'confirmation-text';
     if (proof.flippedTo && !before.flipped && resolve(proof.flippedTo, false).el && !(proof.control && resolve(proof.control, false).el)) return 'control-flipped';
     return null;`,
    null,
  );
}

/** Does the current page say, about the target and not about another listing, that the ad is gone? */
export async function saysGone(cdp: CDPClient, target: AdTarget, markers: string[]): Promise<boolean> {
  return probe(cdp, target, `return !(here && here !== ID) && say(${JSON.stringify(markers)}).length > 0;`, false);
}

/** True unless the page URL names another listing. */
export async function pageMayBeTarget(cdp: CDPClient, target: AdTarget): Promise<boolean> {
  return probe(cdp, target, "return !here || here === ID;", false);
}
