/** Accent/case-insensitive, punctuation-free, single-spaced text. */
export function normalizeText(s: string | undefined | null): string {
  return String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
