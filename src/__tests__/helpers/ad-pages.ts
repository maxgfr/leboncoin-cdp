/**
 * Minimal owner-side pages for the management flows (ad page with an overflow
 * menu, confirmation dialog, « mes annonces » card list). Built from the
 * patterns seen live — accessible names and roles, no class names.
 *
 * Every caller-supplied value is plain text: it is HTML-escaped before it is
 * interpolated (text and attribute contexts alike), and `adId` must be digits
 * only, so no fixture argument can inject markup or script.
 */
const header = `<header><a href="/account/private/home" aria-label="Mon compte">M</a></header>`;

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escape a value for an HTML text node or a quoted attribute value. */
export function escapeHtml(value: string): string {
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** Leboncoin ad ids are numeric; reject anything else before it reaches an href. */
export function assertAdId(adId: string): string {
  if (!/^\d+$/.test(adId)) throw new Error(`invalid adId (digits only): ${JSON.stringify(adId)}`);
  return adId;
}

const button = (label: string, role = ""): string => `<button type="button"${role ? ` role="${escapeHtml(role)}"` : ""}>${escapeHtml(label)}</button>`;

export function adPage(opts: { controls?: string[]; menu?: string[]; menuOpen?: boolean; banner?: string } = {}): string {
  const controls = (opts.controls ?? []).map((c) => button(c)).join("");
  const menu = opts.menu?.length
    ? `<button type="button" aria-haspopup="menu" aria-label="Plus d'actions">…</button>
       <div role="menu" ${opts.menuOpen ? "" : "hidden"}>${opts.menu.map((m) => button(m, "menuitem")).join("")}</div>`
    : "";
  const banner = opts.banner ? `<div role="status">${escapeHtml(opts.banner)}</div>` : "";
  return `<!doctype html><html><body>${header}<main><h1>MacBook Air M1 2020</h1>${banner}${controls}${menu}</main></body></html>`;
}

export function confirmDialog(title: string, confirm = "Confirmer"): string {
  return `<!doctype html><html><body>${header}<main><h1>MacBook Air M1 2020</h1></main>
    <div role="dialog" aria-modal="true"><h2>${escapeHtml(title)}</h2><button type="button">Annuler</button>${button(confirm)}</div></body></html>`;
}

export function messagePage(text: string, controls: string[] = []): string {
  return `<!doctype html><html><body>${header}<main><p>${escapeHtml(text)}</p>${controls.map((c) => button(c)).join("")}</main></body></html>`;
}

export function myAdsPage(adId: string, controls: string[]): string {
  return `<!doctype html><html><body>${header}<main><h1>Mes annonces</h1><ul>
    <li><a href="/ad/informatique/999">Autre annonce</a><button type="button">Supprimer</button></li>
    <li><a href="/ad/informatique/${escapeHtml(assertAdId(adId))}">MacBook Air M1 2020</a>${controls.map((c) => button(c)).join("")}</li>
  </ul></main></body></html>`;
}
