import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type CuActionSheet, type CuSheet, isRealEstateCategory, runCuSheet } from "../computer-use";
import { isOnFinalStep, runWizard } from "../deposit-wizard";
import { matchFields, pickCategoryCard } from "../field-match";
import { introspectForm } from "../form-introspect";
import { parseAnnonce, writeAnnonce } from "../markdown";
import { runPublish } from "../publish";
import type { Annonce } from "../types";
import { DomCDP } from "./helpers/dom-cdp";

vi.mock("../utils", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  delay: () => Promise.resolve(),
}));

const sale: Annonce = {
  slug: "ex",
  title: "Appartement 5 pièces 102 m²",
  category: "Ventes immobilières",
  price: 259000,
  address: "10 rue de Lyon, 75012 Paris",
  zipcode: "75012",
  attributes: { "Type de bien": "Appartement", "Taxe foncière": "1762", "Charges de copropriété annuelles": "3155" },
  description: "Appartement lumineux et spacieux près de la gare.",
  photos: ["macbook.jpg"],
  status: "draft",
};

function setup(overrides: Partial<Annonce> = {}) {
  const root = mkdtempSync(join(tmpdir(), "lbc-immo-"));
  const dir = join(root, "ex");
  cpSync(resolve(__dirname, "../../assets/example-annonce"), dir, { recursive: true });
  writeAnnonce(dir, { ...sale, ...overrides });
  return { root, dir };
}

function sheet(overrides: Partial<Annonce> = {}) {
  const result = runCuSheet(setup(overrides).root, "ex");
  expect(result.ok).toBe(true);
  return { md: readFileSync(result.path as string, "utf8"), data: result.sheet as CuSheet };
}

describe("real-estate sheets", () => {
  it("recognises exact category names, ignoring accents and case", () => {
    for (const name of ["Ventes immobilières", " VENTES immobilieres ", "Locations", "colocations"]) expect(isRealEstateCategory(name)).toBe(true);
    for (const name of ["Locations de vacances", "Ordinateurs", null, undefined]) expect(isRealEstateCategory(name)).toBe(false);
    expect(pickCategoryCard([{ name: "Colocations" }], "Locations").index).toBe(-1);
    expect(pickCategoryCard([{ name: "Locations" }], "Colocations").index).toBe(-1);
  });

  it("prints seven steps, sale amounts only on the price step and one consistent stop rule", () => {
    const { md, data } = sheet();
    expect(md.match(/^### Step .*/gm)).toEqual([
      "### Step 1 — « Commençons par l'essentiel ! »",
      "### Step 2 — « Où se situe votre bien ? »",
      "### Step 3 — « Dites-nous en plus »",
      "### Step 4 — « Ajoutez des photos »",
      "### Step 5 — « Décrivez votre bien ! »",
      "### Step 6 — « Quel est votre prix ? »",
      "### Step 7 (final) — « Vos coordonnées »",
    ]);
    expect(md).toContain(sale.address);
    expect(md).toContain(sale.description);
    expect(md).toContain("Type de bien → Appartement");
    expect(md).toContain("« Votre prix de vente * » = 259000");
    expect(md).toContain("« Taxe foncière » = 1762; « Charges annuelles de copropriété » = 3155.");
    expect(md.split("### Step 6")[0]).not.toMatch(/Taxe foncière|Charges de copropriété/);
    expect(md).toContain("STOP before « Continuer »: the footer reads « En validant la diffusion de mon annonce");
    expect(data.safety.join(" ")).toContain("Vos coordonnées");
    expect(md).not.toMatch(/Je confirme l'exactitude|État \*|Je vends|10 MB|20 photos/);
    expect(md).toContain("3.8 MB");
    expect(sheet({ address: undefined }).md).toContain("STOP and ask the user for the full street address");
  });

  for (const category of ["Locations", "Colocations"]) {
    it(`uses rent and no sale amounts for ${category}`, () => {
      const { md, data } = sheet({ category, price: 850 });
      expect(md).toContain("« Loyer » = 850");
      expect(md).toContain("If the form distinguishes charges, STOP");
      expect(md).not.toMatch(/prix de vente|Taxe foncière|copropriété/);
      expect(data.values.attributes).toEqual({ "Type de bien": "Appartement" });
    });
  }

  it("removes pending DPE from the instructions and JSON and preserves explicit grades or exemption", () => {
    const { md, data } = sheet({ attributes: { "Classe énergie": "DPE en cours", GES: "C" } });
    expect(md).not.toMatch(/→ DPE en cours|GES → C/);
    expect(data.values.attributes).toEqual({});
    expect(data.safety.join(" ")).toContain("leave both empty and tell the user");
    expect(sheet({ attributes: { "Classe énergie": "B", GES: "c" } }).data.values.attributes).toEqual({ "Classe énergie": "B", GES: "C" });
    expect(sheet({ attributes: { DPE: "Non soumis au DPE" } }).md).toContain("DPE → Non soumis au DPE");
  });

  it("explains the one-page edit and free save, retaining the ad's status", () => {
    const { root } = setup({ status: "paused" });
    const result = runCuSheet(root, "ex", "edit").sheet as CuActionSheet;
    expect(result.steps.join(" ")).toContain("single page");
    expect(result.stop_rule).toContain("Modifier sans booster mon annonce");
    expect(result.record).toContain("--status paused");
    expect(result.changes).toContainEqual({ field: "Location", value: sale.address });
  });

  it("blocks unfinished copy on publish and edit sheets only", () => {
    const { root } = setup({ description: sale.description + " [TBD]" });
    expect(runCuSheet(root, "ex").ok).toBe(false);
    expect(runCuSheet(root, "ex", "edit").ok).toBe(false);
    expect(runCuSheet(root, "ex", "deactivate").ok).toBe(true);
  });
});

const footer = " <p>En validant la diffusion de mon annonce, j’accepte les conditions générales d’utilisation…</p>";
const contact =
  '<input aria-label="Adresse e-mail *" type="email" name="email" value="a@example.org"><input type="tel" value="0600000000"><button role="switch" aria-checked="false">Démarchage</button>';
function page(title: string, controls: string) {
  return `<main><h2 id="step-title">${title}</h2> <form> ${controls} <button type="button">Continuer</button></form></main>`;
}

function site(
  category = sale.category,
  price = '<input aria-label="Votre prix de vente *"><input aria-label="Taxe foncière"><input aria-label="Charges annuelles de copropriété">',
  terms = footer,
) {
  const pages = [
    page(
      "Commençons par l’essentiel !",
      `<input name="subject"><button type="button" aria-label="Choix 1 : catégorie ${category} dans la famille Immobilier">Choix</button>`,
    ),
    page(
      "Où se situe votre bien ?",
      `<input name="location" role="combobox" aria-controls="list" aria-label="Adresse *" value="Autre adresse"><div id="list" role="listbox"><div role="option">${sale.address}</div></div>`,
    ),
    page(
      "Dites-nous en plus",
      '<select aria-label="Choisissez votre type de bien *"><option></option><option>Appartement</option></select><select aria-label="Classe énergie"><option></option><option>B</option><option>Non soumis au DPE</option></select>',
    ),
    page("Ajoutez des photos", '<input type="file" accept="image/*">'),
    page("Décrivez votre bien !", '<textarea name="body">Texte généré</textarea>'),
    page("Quel est votre prix ?", price),
    page("Vos coordonnées", contact + terms),
  ];
  const state = { index: 0, submitted: 0 };
  const cdp = new DomCDP(pages[0], {
    onClick(label, _el, self) {
      if (label !== "Continuer") return;
      if (state.index === 6) {
        state.submitted++;
        self.url = "https://www.leboncoin.fr/ad/ventes_immobilieres/3138258318";
        return "<p>Votre annonce est en ligne</p>";
      }
      return pages[++state.index];
    },
  });
  return { cdp, state };
}

describe("real-estate CDP deposit", () => {
  for (const opts of [{ diagnostic: true }, { timeoutSubmitMs: 5 }]) {
    it(`walks all seven steps without submitting in ${JSON.stringify(opts)}`, async () => {
      const { cdp, state } = site();
      const { root } = setup({ attributes: { ...sale.attributes, "Classe énergie": "DPE en cours" } });
      const result = await runPublish(root, "ex", opts, { connect: async () => cdp as never });
      expect(state).toEqual({ index: 6, submitted: 0 });
      expect(result.report?.wizard?.stop).toBe("final");
      expect(result.report?.formMapSteps?.map((s) => s.final)).toEqual([false, false, false, false, false, false, true]);
      expect(result.report?.warnings?.join(" ")).toContain("DPE pending");
      expect(result.report?.formMapSteps?.[2].fields.find((f) => f.label === "Classe énergie")?.value).toBe("");
      expect(result.report?.formMapSteps?.[5].fields.map((f) => f.value)).toEqual(["259000", "1762", "3155"]);
      expect(result.report?.missing).toEqual([]);
      expect(cdp.uploaded).toHaveLength(1);
      expect(JSON.stringify(result.report)).not.toMatch(/a@example.org|0600000000/);
      expect(cdp.document.querySelector("input")?.value).toBe("a@example.org");
      expect(cdp.document.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
    });
  }
  it("refuses --yes if the contact page changes between review and submission", async () => {
    const { cdp, state } = site();
    const send = cdp.send.bind(cdp);
    cdp.send = async (method, params) => {
      if (method === "Page.captureScreenshot" && state.index === 6) {
        cdp.load(page("Quel est votre prix ?", '<input aria-label="Votre prix de vente *" value="259000">'));
      }
      return send(method, params);
    };
    const result = await runPublish(setup().root, "ex", { yes: true, timeoutSubmitMs: 5 }, { connect: async () => cdp as never });
    expect(result.report?.wizard?.stop).toBe("final");
    expect(result.reason).toBe("form-error");
    expect(cdp.clicks.filter((c) => c === "Continuer")).toHaveLength(6);
  });
  it("only submits once with --yes and both final signals", async () => {
    const { cdp, state } = site();
    const { root, dir } = setup();
    const result = await runPublish(root, "ex", { yes: true, timeoutSubmitMs: 100 }, { connect: async () => cdp as never });
    expect(result.ok).toBe(true);
    expect(state.submitted).toBe(1);
    expect(parseAnnonce(dir).status).toBe("published");
  });
  it("stops on either final signal and refuses --yes when the terms disappeared", async () => {
    expect(await isOnFinalStep(new DomCDP(page("Autre titre", footer)) as never)).toBe(true);
    const { cdp, state } = site(sale.category, undefined, "");
    const result = await runPublish(setup().root, "ex", { yes: true, timeoutSubmitMs: 5 }, { connect: async () => cdp as never });
    expect(result.reason).toBe("form-error");
    expect(result.report?.readiness?.ready).toBe(false);
    expect(state.submitted).toBe(0);
  });
  it("refuses to proceed on an unknown step and never treats email as the address", async () => {
    const cdp = new DomCDP(page("Étape inconnue", contact));
    const map = await introspectForm(cdp as never);
    expect(matchFields(map, sale).matches).toEqual([]);
    expect((await runWizard(cdp as never, sale, { photos: [] })).stop).toBe("stuck");
    expect(cdp.clicks).toEqual([]);
  });
  it("does not use a prefilled address if the user did not supply it", async () => {
    const { cdp, state } = site();
    const r = await runWizard(cdp as never, { ...sale, address: undefined }, { photos: [] });
    expect(r.stop).toBe("missing-required");
    expect(state.index).toBe(1);
  });
  it("enters a single rent, and stops before touching ambiguous amounts", async () => {
    for (const split of [true, false]) {
      const { cdp, state } = site("Locations", '<input aria-label="Loyer *">' + (split ? '<input aria-label="Charges mensuelles">' : ""));
      const r = await runWizard(cdp as never, { ...sale, category: "Locations", price: 850 }, { photos: ["/tmp/photo.jpg"] });
      expect(r.stop).toBe(split ? "stuck" : "final");
      expect(r.steps[5]?.formMap.fields[0]?.value).toBe(split ? "" : "850");
      expect(state.index).toBe(split ? 5 : 6);
      if (split) expect(r.error).toContain("Ask the user");
    }
  });
});

describe("DPE controls", () => {
  for (const [value, expected] of [
    ["B", "B"],
    ["Non soumis au DPE", "Non soumis au DPE"],
    ["DPE en cours", ""],
    ["D", ""],
    ["A", ""],
    ["", ""],
  ]) {
    it(`only picks an exact, explicit energy option for "${value}"`, async () => {
      const cdp = new DomCDP(
        page("Dites-nous en plus", '<select aria-label="Classe énergie"><option></option><option>B</option><option>Non soumis au DPE</option></select>'),
      );
      await runWizard(cdp as never, { ...sale, attributes: { DPE: value } }, { photos: [], maxSteps: 1 });
      expect(cdp.document.querySelector("select")?.value).toBe(expected);
    });
  }
  it("does not advance past a prefilled exemption for a pending DPE", async () => {
    const cdp = new DomCDP(page("Dites-nous en plus", '<select aria-label="Classe énergie"><option>Non soumis au DPE</option></select>'));
    const result = await runWizard(cdp as never, { ...sale, attributes: { DPE: "en cours" } }, { photos: [] });
    expect(result.stop).toBe("stuck");
    expect(cdp.clicks).toEqual([]);
  });
});

describe("a DPE exemption is the owner's choice", () => {
  const PREFILLED: [string, string][] = [
    ["select", '<select aria-label="Classe énergie"><option value="0"></option><option value="8" selected>Non soumis au DPE</option></select>'],
    ["combobox input", '<input role="combobox" aria-label="Classe énergie" value="Non soumis au DPE">'],
    ["combobox button", '<button type="button" role="combobox" aria-label="Classe énergie">Non soumis au DPE</button>'],
    [
      "radio group",
      '<div role="radiogroup" aria-label="Classe énergie"><button type="button" role="radio" aria-checked="true">Non soumis au DPE</button><button type="button" role="radio" aria-checked="false">B</button></div>',
    ],
    ["native radio", '<fieldset><legend>Classe énergie</legend><label><input type="radio" name="dpe" checked> Non soumis au DPE</label></fieldset>'],
    ["checkbox", '<label><input type="checkbox" checked> Mon bien n’est pas soumis au DPE</label>'],
    ["hidden field", '<input type="hidden" name="energy_rate" value="Non soumis au DPE">'],
  ];

  /** The seven-step site, with `controls` on « Dites-nous en plus ». */
  function prefilled(controls: string) {
    const s = site();
    const load = s.cdp.load.bind(s.cdp);
    s.cdp.load = (html: string) => load(html.includes("Dites-nous en plus") ? page("Dites-nous en plus", controls) : html);
    return s;
  }

  for (const [name, controls] of PREFILLED) {
    it(`--yes never submits one Leboncoin prefilled (${name})`, async () => {
      const { cdp, state } = prefilled(controls);
      const { root, dir } = setup();
      const res = await runPublish(root, "ex", { yes: true, timeoutSubmitMs: 5 }, { connect: async () => cdp as never });
      expect(state.submitted).toBe(0);
      expect(state.index).toBe(2);
      expect(res).toMatchObject({ ok: false, reason: "form-error" });
      expect(res.report?.wizard?.error).toMatch(/exemption is the owner's to choose/);
      expect(parseAnnonce(dir).status).toBe("draft");
    });
  }

  it("another exemption in annonce.md is not this one", async () => {
    const { cdp, state } = prefilled(PREFILLED[5]?.[1] as string);
    const { root } = setup({ attributes: { ...sale.attributes, "Taxe foncière": "Exempté" } });
    const res = await runPublish(root, "ex", { yes: true, timeoutSubmitMs: 5 }, { connect: async () => cdp as never });
    expect(state.submitted).toBe(0);
    expect(res.report?.wizard?.error).toMatch(/exemption is the owner's to choose/);
  });

  it("goes through when annonce.md says it under another name", async () => {
    for (const attributes of [{ "Mon bien n'est pas soumis au DPE": "oui" }, { Diagnostics: "Non soumis au DPE" }, { Diagnostics: "Exempté" }]) {
      const { cdp, state } = prefilled(PREFILLED[5]?.[1] as string);
      const { root } = setup({ attributes: { ...sale.attributes, ...attributes } });
      await runPublish(root, "ex", { yes: true, timeoutSubmitMs: 100 }, { connect: async () => cdp as never });
      expect(state.submitted, JSON.stringify(attributes)).toBe(1);
    }
  });

  it("goes through when annonce.md says it", async () => {
    const { cdp, state } = prefilled(PREFILLED[0]?.[1] as string);
    const { root } = setup({ attributes: { ...sale.attributes, "Classe énergie": "Non soumis au DPE" } });
    expect((await runPublish(root, "ex", { yes: true, timeoutSubmitMs: 100 }, { connect: async () => cdp as never })).ok).toBe(true);
    expect(state.submitted).toBe(1);
  });

  it("a title that mentions it is not a statement of the form", async () => {
    const { cdp, state } = site();
    const { root } = setup({ title: "Garage non soumis au DPE" });
    await runPublish(root, "ex", { yes: true, timeoutSubmitMs: 5 }, { connect: async () => cdp as never });
    expect(state.submitted).toBe(1);
  });

  it("stops on a prefilled grade that is not the owner's either", async () => {
    const grade = (g: string) => `<select aria-label="Classe énergie"><option></option><option selected>${g}</option></select>`;
    for (const attributes of [sale.attributes, { ...sale.attributes, DPE: "C" }]) {
      const { cdp, state } = prefilled(grade("D"));
      const res = await runPublish(setup({ attributes }).root, "ex", { yes: true, timeoutSubmitMs: 5 }, { connect: async () => cdp as never });
      expect(state.submitted).toBe(0);
      expect(res.report?.wizard?.stop).toBe("stuck");
    }
  });

  it("also on edit", async () => {
    const cdp = new DomCDP(page("Modifier", `<input name="subject">${PREFILLED[0]?.[1]}`));
    const r = await runWizard(cdp as never, sale, { edit: true, photos: [], finalButtons: [{ textCandidates: ["Continuer"], css: [] }] });
    expect(r.stop).toBe("stuck");
    expect(cdp.clicks).toEqual([]);
  });
});
