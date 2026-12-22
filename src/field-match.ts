/**
 * Semantic field matching — PURE functions, no DOM, no CDP.
 *
 * Given the live form map (form-introspect.ts) and the annonce, decide which
 * control receives which value by MEANING: a legacy selectors.ts hit first, then
 * the control's technical identity (name / id / data-qa-id / react-hook-form
 * container name), then the words of its visible label / accessible name /
 * placeholder. A renamed `name=`, a new hashed class or a re-ordered step
 * therefore keeps working as long as the label still says what the field is.
 *
 * Attributes (`attributes:` in annonce.md) match by technical key
 * (`mileage`), by react-hook-form suffix (`brand` → `computer_brand`) or by
 * visible label (`Kilométrage`), so the agent can copy labels straight from
 * form-map.json.
 */
import type { FieldDescriptor, FormMap } from "./form-introspect";
import { ATTRIBUTE_LABELS, LOGICAL_FIELDS, type LogicalField, type LogicalFieldName } from "./selectors";
import { normalizeText } from "./normalize";
import { isRealEstateCategory, realEstateKind, isContactField, isRentField, ambiguousRent, estateAttributes, estateField } from "./real-estate";
import type { Annonce } from "./types";

export type MatchTarget = { kind: "logical"; name: LogicalFieldName } | { kind: "attribute"; key: string };

export type MatchVia = "selector" | "name" | "suffix" | "label" | "placeholder" | "type";

export interface FieldMatch {
  field: FieldDescriptor;
  target: MatchTarget;
  /** The value to write (booleans as "true"/"false"). */
  value: string;
  /** Secondary hint (e.g. the city to pick among location suggestions). */
  hint?: string;
  confidence: number;
  via: MatchVia;
}

export interface MatchResult {
  matches: FieldMatch[];
  /** annonce attributes no control on this form matched. */
  unmatchedAttributes: string[];
}

export { normalizeText } from "./normalize";

function hasWord(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

function tokens(s: string): string[] {
  return normalizeText(s)
    .split(" ")
    .filter((t) => t.length > 1);
}

/** Street-address suggestions: same numbers and ≥ 60 % of the words (pickOption `strict`). */
export const ADDRESS_MIN_OVERLAP = 0.6;

/**
 * Index of the option that best matches `wanted`: exact > prefix (either way) >
 * contains (either way) > best token overlap. -1 when nothing is close.
 *
 * `strict` (street addresses): every number of `wanted` must be in the option
 * (« 10 rue de Lyon » never takes « 1 Rue de Lyon »), an option is never taken
 * just because `wanted` contains it (the bare city), and a token-overlap pick
 * must cover at least `minOverlap` of the wanted tokens.
 */
export function pickOption(options: string[], wanted: string, strict?: { minOverlap: number }): number {
  const w = normalizeText(wanted);
  if (!w || options.length === 0) return -1;
  const norm = options.map(normalizeText);
  const numbers = strict ? w.split(" ").filter((t) => /^\d+$/.test(t)) : [];
  const allowed = (o: string) => !!o && numbers.every((n) => ` ${o} `.includes(` ${n} `));
  const tiers: ((o: string) => boolean)[] = [
    (o) => o === w,
    (o) => o.startsWith(w) || (!strict && o.length > 2 && w.startsWith(o)),
    (o) => o.includes(w) || (!strict && o.length > 2 && w.includes(o)),
  ];
  for (const tier of tiers) {
    const i = norm.findIndex((o) => allowed(o) && tier(o));
    if (i >= 0) return i;
  }
  const wt = new Set(tokens(wanted));
  const minScore = strict ? Math.max(1, Math.ceil(wt.size * strict.minOverlap)) : 1;
  let best = -1;
  let bestScore = minScore - 1;
  norm.forEach((o, i) => {
    if (!allowed(o)) return;
    const score = [...new Set(tokens(o))].filter((t) => wt.has(t)).length;
    // Ties go to the shortest label: « Paris (75012) » over « Avenue de Paris, Paris (75012) ».
    if (score > bestScore || (score === bestScore && score > 0 && o.length < (norm[best] ?? "").length)) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

/**
 * Pick a category card (suggestion or tree leaf) for the annonce's category:
 * by category name, then by family. Falls back to the site's own first
 * suggestion (it is computed from the title) — flagged `guessed` so the report
 * tells the user to double-check it.
 */
export function pickCategoryCard(cards: { name: string; family?: string }[], wanted: string): { index: number; guessed: boolean } {
  if (cards.length === 0) return { index: -1, guessed: true };
  if (isRealEstateCategory(wanted)) {
    const index = cards.findIndex((c) => normalizeText(c.name) === normalizeText(wanted) && (!c.family || normalizeText(c.family) === "immobilier"));
    return { index, guessed: index < 0 };
  }
  const byName = pickOption(
    cards.map((c) => c.name),
    wanted,
  );
  if (byName >= 0) return { index: byName, guessed: false };
  const byFamily = pickOption(
    cards.map((c) => c.family ?? ""),
    wanted,
  );
  if (byFamily >= 0) return { index: byFamily, guessed: false };
  return { index: 0, guessed: true };
}

/** True when the control already holds a value (text, checked box, selected radio). */
export function isFieldFilled(f: FieldDescriptor): boolean {
  if (f.type === "checkbox" || f.type === "switch" || f.type === "radio") return f.checked === true;
  return String(f.value ?? "").trim() !== "";
}

export function truthy(v: string): boolean {
  return /^(true|1|oui|yes|on)$/i.test(v.trim());
}

/** A textarea's value as React keeps it (line endings folded, outer blanks trimmed). */
export function textBlock(s: string | undefined | null): string {
  return String(s ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
}

/**
 * True when the control already shows `wanted` — the wizard then leaves it alone
 * (and reports it "prefilled"). A list control (select / combobox with options)
 * counts as set when the option `wanted` would pick is the one shown — « 12 à
 * 14 » is satisfied by « 12 à 14” (33cm à 37cm) ». A textarea must match exactly.
 */
/** What the control shows: a `<select>` holds an option's code (« 3 »), its reader sees the label (« C »). */
export function shownText(f: FieldDescriptor): string {
  const option = f.type === "select" ? f.options?.find((o) => o.value === f.value) : undefined;
  return option?.label || String(f.value ?? "");
}

export function valueAlreadySet(f: FieldDescriptor, wanted: string): boolean {
  if (f.type === "checkbox" || f.type === "switch") return (f.checked === true) === truthy(wanted);
  if (f.type === "textarea") return textBlock(f.value) !== "" && textBlock(f.value) === textBlock(wanted);
  const shown = normalizeText(shownText(f));
  if (!shown) return false;
  if (shown === normalizeText(wanted)) return true;
  const labels = (f.options ?? []).map((o) => o.label);
  if ((f.type === "combobox" || f.type === "select") && labels.length) {
    const i = pickOption(labels, wanted);
    return i >= 0 && normalizeText(labels[i]) === shown;
  }
  return false;
}

/** The annonce value behind a logical field (null = nothing to write). */
export function logicalValue(a: Annonce, name: LogicalFieldName): { value: string; hint?: string } | null {
  switch (name) {
    case "title":
      return a.title ? { value: a.title } : null;
    case "description":
      return a.description ? { value: a.description } : null;
    case "price":
      return a.price > 0 ? { value: String(a.price) } : null;
    case "location":
      // Live (2026-11) « À quelle adresse se trouve le bien ? » only accepts a full
      // street address picked among its suggestions: no `address` = nothing to type
      // (the agent asks the user; a city or a geolocation is never substituted).
      return a.address?.trim() ? { value: a.address.trim() } : null;
    case "donation":
      return a.price > 0 ? { value: "Je vends" } : null;
    case "category":
      return a.category ? { value: a.category } : null;
    case "condition":
      return a.condition ? { value: a.condition } : null;
    case "shipping":
      return typeof a.shipping === "boolean" ? { value: String(a.shipping) } : null;
    case "photos":
      return null; // uploaded through the file input, not typed
  }
}

function identities(f: FieldDescriptor): string[] {
  return [f.name, f.rhfName, f.dataQaId, f.id].map(normalizeText).filter(Boolean);
}

function labelTexts(f: FieldDescriptor): string[] {
  return [f.label, ...(f.altLabels ?? [])].map(normalizeText).filter(Boolean);
}

function scoreLogical(f: FieldDescriptor, name: LogicalFieldName, spec: LogicalField): { confidence: number; via: MatchVia } | null {
  if (!spec.types.includes(f.type)) return null;
  if (f.cssHits?.includes(name)) return { confidence: 1, via: "selector" };
  const ids = identities(f);
  if (spec.names.some((n) => ids.includes(normalizeText(n)))) return { confidence: 0.95, via: "name" };
  const labels = labelTexts(f);
  if (spec.labels.some((l) => labels.some((t) => hasWord(t, normalizeText(l))))) return { confidence: 0.8, via: "label" };
  const ph = normalizeText(f.placeholder);
  if (spec.labels.some((l) => hasWord(ph, normalizeText(l)))) return { confidence: 0.6, via: "placeholder" };
  // A type only one logical field can take (a file input → photos) needs no label.
  if (spec.types.length === 1 && spec.types[0] === f.type && f.type === "file") return { confidence: 0.5, via: "type" };
  return null;
}

function scoreAttribute(f: FieldDescriptor, key: string): { confidence: number; via: MatchVia } | null {
  if (f.type === "file") return null;
  const k = normalizeText(key);
  if (!k) return null;
  const ids = identities(f);
  if (ids.includes(k)) return { confidence: 0.95, via: "name" };
  const kSnake = k.replace(/ /g, "_");
  const rawIds = [f.name, f.rhfName, f.dataQaId].filter(Boolean).map((s) => String(s).toLowerCase());
  if (rawIds.some((id) => id.endsWith(`_${kSnake}`))) return { confidence: 0.85, via: "suffix" };
  const labels = labelTexts(f);
  if (labels.some((t) => t === k || t.startsWith(`${k} `))) return { confidence: 0.8, via: "label" };
  const aliases = attributeLabels(key).map(normalizeText);
  if (aliases.some((al) => labels.some((t) => t === al))) return { confidence: 0.75, via: "label" };
  if (normalizeText(f.placeholder) === k) return { confidence: 0.6, via: "placeholder" };
  return null;
}

/** The live labels of a technical attribute key: `computer_screen_size` → « Taille d'écran » (via `screen_size`). */
export function attributeLabels(key: string): string[] {
  const parts = key.trim().toLowerCase().split("_").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const hit = ATTRIBUTE_LABELS[parts.slice(i).join("_")];
    if (hit) return hit;
  }
  return [];
}

/**
 * Assign annonce values to live controls. Greedy by confidence: each control
 * receives at most one value and each logical field / attribute is written at
 * most once. Logical fields win ties over attributes.
 */
export function matchFields(map: FormMap, a: Annonce, logical: Record<LogicalFieldName, LogicalField> = LOGICAL_FIELDS): MatchResult {
  type Candidate = FieldMatch & { order: number };
  const candidates: Candidate[] = [];
  let order = 0;
  const kind = realEstateKind(a.category);
  const splitRent = kind === "rental" && ambiguousRent(map);
  const fields = map.fields.filter((f) => !isContactField(f));

  for (const name of Object.keys(logical) as LogicalFieldName[]) {
    const value = name === "photos" ? { value: "" } : logicalValue(a, name);
    if (!value) continue;
    if (kind && (name === "donation" || name === "shipping" || name === "category")) continue;
    if (splitRent && name === "price") continue;
    for (const field of fields) {
      const rent = kind === "rental" && name === "price";
      if (rent && (!isRentField(field) || !logical.price.types.includes(field.type))) continue;
      const s = rent ? { confidence: 1, via: "label" as const } : scoreLogical(field, name, logical[name]);
      if (s) candidates.push({ field, target: { kind: "logical", name }, ...value, ...s, order: order++ });
    }
  }
  const attrs = Object.entries(kind ? estateAttributes(a.attributes, kind).values : (a.attributes ?? {}));
  for (const [key, raw] of attrs) {
    const value = String(raw ?? "");
    if (!value) continue;
    const special = kind && estateField(key);
    for (const field of fields) {
      const target = kind && (estateField(field.label) ?? estateField(field.name ?? ""));
      if (target && target !== special) continue;
      const s = special && target === special ? { confidence: 1, via: "label" as const } : scoreAttribute(field, key);
      if (s) candidates.push({ field, target: { kind: "attribute", key }, value, ...s, confidence: s.confidence - 0.01, order: order++ });
    }
  }

  candidates.sort((x, y) => y.confidence - x.confidence || x.order - y.order);
  const usedFields = new Set<FieldDescriptor>();
  const usedTargets = new Set<string>();
  const matches: FieldMatch[] = [];
  for (const c of candidates) {
    const t = c.target.kind === "logical" ? `l:${c.target.name}` : `a:${c.target.key}`;
    if (usedFields.has(c.field) || usedTargets.has(t)) continue;
    usedFields.add(c.field);
    usedTargets.add(t);
    const { order: _o, ...m } = c;
    matches.push(m);
  }
  const unmatchedAttributes = attrs.map(([k]) => k).filter((k) => !usedTargets.has(`a:${k}`));
  return { matches, unmatchedAttributes };
}
