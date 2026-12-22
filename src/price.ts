/** One group separator per amount: a space of any kind (no-break and narrow included), a dot, a comma or an apostrophe. */
const SPACES = /[\s\u00a0\u2007\u2009\u202f]+/g;
const WHOLE = /^(\d+|[1-9]\d{0,2}(?:([ .,'’])\d{3})(?:\2\d{3})*)(?:([.,])(\d{1,2}))?$/;

/**
 * A price as people write it, in euros: "650", "259 000 €", "1.250,50", "1 250.5".
 * Null for anything that is not wholly an amount ("259k", "12 34", "1.250.5"):
 * a price is read entirely or refused, never cut at the first odd character.
 */
export function parsePrice(raw: string): number | null {
  const text = raw
    .replace(SPACES, " ")
    .trim()
    .replace(/^€ ?/, "")
    .replace(/ ?(?:€|eur|euros?)$/i, "");
  const m = text.match(WHOLE);
  if (!m) return null;
  const [, whole = "", group, decimal, cents] = m;
  if (group && group === decimal) return null;
  const n = Number(`${whole.replace(/\D/g, "")}.${cents ?? "0"}`);
  return Number.isSafeInteger(Math.trunc(n)) ? n : null;
}
