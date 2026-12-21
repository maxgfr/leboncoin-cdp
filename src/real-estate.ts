import type { FieldDescriptor, FormMap } from "./form-introspect";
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
