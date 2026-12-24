import type { FieldDescriptor, FormMap } from "./form-introspect";
import type { CDPClient } from "./cdp";
import { NORM_JS } from "./deposit-form";
import { shownText } from "./field-match";
import { normalizeText } from "./normalize";

export const REAL_ESTATE_CATEGORIES = ["Ventes immobilières", "Locations", "Colocations"] as const;

export function realEstateKind(category?: string | null): "sale" | "rental" | undefined {
  const name = normalizeText(category);
  const categoryName = REAL_ESTATE_CATEGORIES.find((c) => normalizeText(c) === name);
  if (!categoryName) return undefined;
  return categoryName === "Ventes immobilières" ? "sale" : "rental";
}

export function isRealEstateCategory(category?: string | null): boolean {
  return realEstateKind(category) !== undefined;
}

export const ESTATE_FOOTER = "En validant la diffusion de mon annonce";
export const WIZARD_REAL_ESTATE = {
  start: "Commençons par l'essentiel !",
  address: "Où se situe votre bien ?",
  addressField: "Adresse *",
  details: "Dites-nous en plus",
  propertyType: "Choisissez votre type de bien *",
  condition: "État du bien",
  energy: "Classe énergie",
  ges: "GES",
  noDpe: "Non soumis au DPE",
  photos: "Ajoutez des photos",
  photoZone: "Cliquez et déposez un nombre illimité de photos",
  describe: "Décrivez votre bien !",
  titleField: "Titre de l'annonce *",
  aiDescription: "Me proposer une description",
  price: "Quel est votre prix ?",
  priceField: "Votre prix de vente *",
  propertyTax: "Taxe foncière",
  coproCharges: "Charges annuelles de copropriété",
  contact: "Vos coordonnées",
  hideNumber: "Masquer le numéro",
  canvassing: "J'accepte d'être démarché par un professionnel du secteur",
  confirm: `${ESTATE_FOOTER}, j'accepte les conditions générales d'utilisation…`,
} as const;

const R = WIZARD_REAL_ESTATE;
export const RENT_QUESTION = "Ask the user which rent amount to enter and whether it includes charges. Never calculate a split.";
export const DPE_WARNING = "DPE pending or invalid: leave both empty and tell the user. Never infer « Non soumis au DPE ».";

/** Compare the actual heading, not arbitrary text in descriptions or a progress bar. */
export function estateStep(map: FormMap): "start" | "address" | "details" | "photos" | "describe" | "price" | "contact" | undefined {
  const title = normalizeText(map.step?.title);
  for (const step of ["start", "address", "details", "photos", "describe", "price", "contact"] as const) {
    if (normalizeText(R[step]) === title) return step;
  }
  if (/^quel est (le|votre) (montant du )?loyer$/.test(title)) return "price";
  return undefined;
}

export function estateField(key: string) {
  const k = normalizeText(key);
  if (/^(classe energie|classe energetique|dpe|energy class)$/.test(k)) return "energy";
  if (/^(classe )?ges$|^ges class$/.test(k)) return "ges";
  if (/^taxe fonciere( annuelle)?$/.test(k)) return "propertyTax";
  if (/^(charges (annuelles )?(de )?copropriete( annuelles)?|copropriete charges( annuelles)?)$/.test(k)) return "coproCharges";
  if (/^(choisissez votre )?type de bien$/.test(k)) return "propertyType";
  return undefined;
}

export function isDpe(key: string): boolean {
  const field = estateField(key);
  return field === "energy" || field === "ges";
}

/** Never send pending diagnostics through the generic fuzzy option picker. */
export function estateAttributes(attrs: Record<string, string>, kind: "sale" | "rental") {
  const values: Record<string, string> = {};
  const grades = new Map<string, string>();
  let invalid = false;
  for (const [key, raw] of Object.entries(attrs)) {
    const field = estateField(key);
    const value = raw.trim();
    if (!value) continue;
    if (kind === "rental" && (field === "propertyTax" || field === "coproCharges")) continue;
    if (field === "energy" || field === "ges") {
      const grade = normalizeText(value) === normalizeText(R.noDpe) ? R.noDpe : value.toUpperCase();
      if (grade !== R.noDpe && !/^[A-G]$/.test(grade)) invalid = true;
      if (grades.has(field) && grades.get(field) !== grade) invalid = true;
      grades.set(field, grade);
      values[key] = grade;
    } else values[key] = value;
  }
  const distinct = new Set(grades.values());
  if (distinct.has(R.noDpe) && distinct.size > 1) invalid = true;
  if (invalid) {
    for (const key of Object.keys(values)) if (isDpe(key)) delete values[key];
  }
  return { values, invalid };
}

/** « Non soumis au DPE », « Exempté », « Mon bien n'est pas soumis au DPE »: a legal statement, only ever the owner's. */
const EXEMPTION = /\b(?:non|pas) soumise?s?\b|\bexempt(?:e|s|es|ion|ions)?\b|\bdispensee?s?\b/;

export function isExemption(text?: string | null): boolean {
  return EXEMPTION.test(normalizeText(text));
}

/** Is this about the energy diagnostics, and not about a tax or a rent cap one can be exempt from too? */
const ABOUT_DPE = /\b(?:dpe|ges|diagnostics?|energ[a-z]*)\b/;

/**
 * Did the owner write the exemption the form shows in annonce.md? Pending or contradictory
 * diagnostics are not a choice, nor is another exemption (« Taxe foncière: Exempté »).
 */
export function exemptionChosen(attrs: Record<string, string> = {}, shown = R.noDpe as string): boolean {
  const { values, invalid } = estateAttributes(attrs, "sale");
  if (invalid) return false;
  const dpe = ABOUT_DPE.test(normalizeText(shown));
  return Object.entries(values).some(([key, value]) =>
    dpe && !ABOUT_DPE.test(normalizeText(`${key} ${value}`))
      ? false
      : isDpe(key)
        ? value === R.noDpe
        : isExemption(key)
          ? /^(true|1|oui|yes|on)$/i.test(value)
          : isExemption(value),
  );
}

/**
 * The exemptions the page currently holds, whatever the control: a select's shown
 * option, a combobox, a ticked radio / checkbox / switch, a pressed button, a hidden
 * field. Free text (title, description) is not a statement of the form.
 */
export async function shownExemptions(cdp: CDPClient): Promise<string[]> {
  const found = await cdp
    .evaluate<string[]>(
      `(() => {
        /* legal-exemption */
        const norm = ${NORM_JS};
        const RE = ${EXEMPTION};
        const text = (e) => ((e && (e.innerText || e.textContent)) || '').replace(/\\s+/g, ' ').trim();
        const on = (e) => e.checked === true || ['aria-checked', 'aria-selected', 'aria-pressed'].some((a) => e.getAttribute(a) === 'true') || /^(checked|on|active)$/.test(e.getAttribute('data-state') || '');
        const nameOf = (e) => [
          e.getAttribute('aria-label') || '',
          (e.getAttribute('aria-labelledby') || '').split(/\\s+/).map((id) => text(document.getElementById(id))).join(' '),
          Array.from(e.labels || []).map(text).join(' '),
          text(e), text(e.closest('label')), String(e.value || ''),
        ];
        const out = [];
        const add = (t) => { if (t && out.indexOf(t) < 0) out.push(t.slice(0, 120)); };
        // A value counts when it IS the exemption, so a title that mentions it is not one.
        const whole = (t) => { const n = norm(t); return RE.test(n) && n.search(RE) <= 20 && n.length <= 60; };
        for (const e of document.querySelectorAll('select')) { const o = e.selectedOptions && e.selectedOptions[0]; if (o && RE.test(norm(text(o) || o.value))) add(text(o) || o.value); }
        for (const e of document.querySelectorAll('input')) {
          const t = (e.type || '').toLowerCase();
          if (t === 'checkbox' || t === 'radio' || t === 'file' || t === 'submit' || t === 'button') continue;
          const free = t !== 'hidden' && e.getAttribute('role') !== 'combobox' && !e.getAttribute('aria-controls') && !e.readOnly;
          if (!free && whole(e.value)) add(e.value);
          else if (free && /\\b(dpe|ges|classe energie|energie)\\b/.test(norm(nameOf(e).slice(0, 3).join(' ') + ' ' + e.name)) && whole(e.value)) add(e.value);
        }
        for (const e of document.querySelectorAll('button[role="combobox"], [role="combobox"]:not(input), button[aria-haspopup]')) if (whole(text(e))) add(text(e));
        for (const e of document.querySelectorAll('input[type="checkbox"], input[type="radio"], [aria-checked], [aria-selected], [aria-pressed], [data-state]')) {
          if (!on(e)) continue;
          const t = nameOf(e).find((x) => whole(x));
          if (t) add(t);
        }
        return out;
      })()`,
      false,
    )
    .catch(() => ["(the form could not be read)"]);
  return Array.isArray(found) ? found : [];
}

export const exemptionError = (shown: string): string =>
  `the form says « ${shown} » and annonce.md does not: this legal exemption is the owner's to choose. Ask, then either set « ${R.energy}: ${R.noDpe} » under attributes: or enter the real grades`;

/** The exemption the form holds that the owner never chose, or null. Never cleared for them: they decide. */
export async function unchosenExemption(cdp: CDPClient, attrs: Record<string, string> | undefined): Promise<string | null> {
  return (await shownExemptions(cdp)).find((shown) => !exemptionChosen(attrs, shown)) ?? null;
}

/** A DPE / GES grade on the form that is not the one in annonce.md (absent there = nobody chose it, except on an ad already online). */
export function gradeMismatch(map: FormMap, values: Record<string, string>, edit: boolean): string | null {
  for (const f of map.fields) {
    const kind = [f.label, f.name, f.rhfName, ...(f.altLabels ?? [])].map((s) => estateField(s ?? "")).find((k) => k === "energy" || k === "ges");
    const shown = shownText(f).trim();
    if (!kind || !shown || f.type === "checkbox" || f.type === "switch") continue;
    const wanted = Object.entries(values).find(([k]) => estateField(k) === kind)?.[1];
    if (wanted ? normalizeText(wanted) === normalizeText(shown) : edit) continue;
    return `« ${f.label || kind} » shows « ${shown} » but annonce.md says ${wanted ? `« ${wanted} »` : "nothing about it"}: ask the user, then correct annonce.md or the form`;
  }
  return null;
}

export function isContactField(f: FieldDescriptor): boolean {
  return [f.name, f.label, f.placeholder, f.rhfName, f.id].some((s) =>
    /\b(e ?mail|courriel|demarche|masquer le numero)\b|^(tel|telephone|phone|mobile)$/.test(normalizeText(s)),
  );
}

export function isRentField(f: FieldDescriptor): boolean {
  return [f.name, f.label, f.placeholder, f.rhfName].some((s) => /\b(loyer|rent)\b/.test(normalizeText(s)));
}

export function ambiguousRent(map: FormMap): boolean {
  const fields = map.fields.filter((f) => f.type === "text" || f.type === "combobox");
  return (
    fields.filter(isRentField).length > 1 ||
    map.fields.some((f) => [f.label, f.name, f.rhfName, f.placeholder].some((s) => /\b(charges?|provisions?|cc|hc|prix de vente)\b/.test(normalizeText(s))))
  );
}
