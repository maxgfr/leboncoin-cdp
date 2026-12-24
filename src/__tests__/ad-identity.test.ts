import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../utils", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, delay: () => Promise.resolve() };
});

import { runDelete } from "../delete";
import { runDeactivate, runEdit, runMarkSold, runReactivate, runRenew } from "../manage";
import { parseAnnonce, writeAnnonce } from "../markdown";
import type { Annonce } from "../types";
import { DomCDP } from "./helpers/dom-cdp";

/**
 * Every click and every proof belongs to ONE listing. The pages below show several:
 * each test records the listing whose card was clicked, not just the button's text.
 */
const ID = "1234567";
const OTHER = "7654321";
const AD_URL = `https://www.leboncoin.fr/ad/informatique/${ID}`;
const LISTING = "/compte/part/mes-annonces";

const published: Annonce = {
  slug: "ad",
  title: "MacBook Air M1 2020",
  category: "Ordinateurs",
  price: 650,
  zipcode: "75012",
  attributes: {},
  photos: [],
  status: "published",
  leboncoin_id: ID,
  leboncoin_url: AD_URL,
  description: "MacBook Air M1, très bon état.",
};

function setup(over: Partial<Annonce> = {}): { dir: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), "lbc-id-"));
  const dir = join(root, "ad");
  mkdirSync(dir, { recursive: true });
  writeAnnonce(dir, { ...published, ...over });
  return { dir, root };
}

type Card = { id: string; title: string; controls: string[] };
const ours = (...controls: string[]): Card => ({ id: ID, title: published.title, controls });
const theirs = (...controls: string[]): Card => ({ id: OTHER, title: "Vélo de course", controls });

const buttons = (labels: string[]) => labels.map((c) => `<button type="button">${c}</button>`).join("");
const card = (c: Card) => `<li><a href="/ad/informatique/${c.id}">${c.title}</a>${buttons(c.controls)}</li>`;
const header = '<header><a href="/account/private/home" aria-label="Mon compte">M</a></header>';
const listing = (cards: Card[], extra = "") =>
  `<html><body>${header}<main><h1>Mes annonces</h1><ul>${cards.map(card).join("")}</ul></main>${extra}</body></html>`;
const adPage = (inner: string) => `<html><body>${header}<main><h1>${published.title}</h1>${inner}</main></body></html>`;
const dialog = (text: string, confirm = "Supprimer") =>
  `<div role="dialog" aria-modal="true"><p>${text}</p><button type="button">Annuler</button><button type="button">${confirm}</button></div>`;

/** A site that records, for each click, the listing it landed on (`dialog` / `page` outside any card). */
function site(start: string, list: string, onClick?: (label: string, where: string) => string | undefined) {
  const hits: string[] = [];
  const cdp = new DomCDP(start, {
    url: AD_URL,
    onNavigate: (url) => (url.includes(LISTING) ? list : url === AD_URL ? start : undefined),
    onClick: (label, el) => {
      const id = el.closest("li")?.querySelector("a")?.getAttribute("href")?.split("/").pop();
      const where = id ?? (el.closest('[role="dialog"]') ? "dialog" : "page");
      hits.push(`${label}@${where}`);
      return onClick?.(label, where);
    },
  });
  return { cdp, hits, deps: { connect: async () => cdp as never } };
}

describe("delete acts on the targeted listing only", () => {
  it("clicks the target's own card (second in the list), and nothing else when no dialog asks for a confirmation", async () => {
    const { dir, root } = setup();
    const list = listing([theirs("Supprimer"), ours("Supprimer")]);
    const { cdp, hits, deps } = site(adPage(""), list, (label, where) => {
      if (label === "Supprimer" && where === ID) return listing([theirs("Supprimer")], '<div role="status">Votre annonce a bien été supprimée.</div>');
      return undefined;
    });
    const res = await runDelete(root, "ad", { yes: true }, deps);
    expect(hits).toEqual([`Supprimer@${ID}`]);
    expect(cdp.document.querySelector(`a[href$="${OTHER}"]`), "the other listing is still there").not.toBeNull();
    expect(res).toMatchObject({ ok: true, proof: "confirmation-text" });
    expect(parseAnnonce(dir).status).toBe("deleted");
  });

  it("without a dialog nor any reaction of the page, the other listing's « Supprimer » is not the confirmation", async () => {
    const { dir, root } = setup();
    const { hits, deps } = site(adPage(""), listing([theirs("Supprimer"), ours("Supprimer")]));
    const res = await runDelete(root, "ad", { yes: true }, deps);
    expect(hits).toEqual([`Supprimer@${ID}`]);
    expect(res.reason).toBe("unconfirmed");
    expect(parseAnnonce(dir).status).toBe("published");
  });

  it("confirms in the dialog its own click opened", async () => {
    const { root } = setup();
    const { hits, deps } = site(adPage(""), listing([theirs("Supprimer"), ours("Supprimer")]), (label, where) => {
      if (where === ID) return listing([theirs("Supprimer"), ours("Supprimer")], dialog(`Supprimer « ${published.title} » ?`));
      if (where === "dialog" && label === "Supprimer") return listing([theirs("Supprimer")], '<div role="status">Votre annonce a bien été supprimée.</div>');
      return undefined;
    });
    expect((await runDelete(root, "ad", { yes: true }, deps)).ok).toBe(true);
    expect(hits).toEqual([`Supprimer@${ID}`, "Supprimer@dialog"]);
  });

  it("does not confirm a dialog about another listing", async () => {
    const { dir, root } = setup();
    const cards = [theirs("Supprimer"), ours("Supprimer")];
    const { hits, deps } = site(adPage(""), listing(cards), (_label, where) =>
      where === ID ? listing(cards, dialog("Voulez-vous supprimer « Vélo de course » ?")) : undefined,
    );
    const res = await runDelete(root, "ad", { yes: true }, deps);
    expect(hits).toEqual([`Supprimer@${ID}`]);
    expect(res.reason).toBe("unconfirmed");
    expect(parseAnnonce(dir).status).toBe("published");
  });

  it("does not confirm a dialog about another listing whose title starts with ours", async () => {
    const { dir, root } = setup();
    const longer: Card = { id: OTHER, title: `${published.title} 16 Go`, controls: ["Supprimer"] };
    const cards = [longer, ours("Supprimer")];
    const { hits, deps } = site(adPage(""), listing(cards), (_label, where) =>
      where === ID ? listing(cards, dialog(`Voulez-vous supprimer « ${longer.title} » ?`)) : undefined,
    );
    expect((await runDelete(root, "ad", { yes: true }, deps)).reason).toBe("unconfirmed");
    expect(hits).toEqual([`Supprimer@${ID}`]);
    expect(parseAnnonce(dir).status).toBe("published");
  });

  it("does not confirm a dialog that was already open before its click", async () => {
    const { root } = setup();
    const cards = [theirs("Supprimer"), ours("Supprimer")];
    const { hits, deps } = site(adPage(""), listing(cards, dialog("Supprimer les annonces sélectionnées ?")));
    expect((await runDelete(root, "ad", { yes: true }, deps)).reason).toBe("unconfirmed");
    expect(hits).toEqual([`Supprimer@${ID}`]);
  });

  it("ids are compared whole: 1234567 is not 12345678", async () => {
    const { root } = setup();
    const { hits, deps } = site(adPage(""), listing([{ id: `${ID}8`, title: "Autre", controls: ["Supprimer"] }]));
    expect((await runDelete(root, "ad", { yes: true }, deps)).reason).toBe("control-not-found");
    expect(hits.filter((h) => h.startsWith("Supprimer"))).toEqual([]);
  });

  it("on the ad's own page, ignores the « Supprimer » of the other ads shown there", async () => {
    const { root } = setup();
    const others = `<section><h2>Mes autres annonces</h2><ul>${card(theirs("Supprimer"))}</ul></section>`;
    const { hits, deps } = site(adPage(others), listing([]));
    expect((await runDelete(root, "ad", { yes: true }, deps)).reason).toBe("control-not-found");
    expect(hits.filter((h) => h.startsWith("Supprimer"))).toEqual([]);
  });

  it("clicks nothing when the browser landed on another ad's page", async () => {
    const { root } = setup();
    const { cdp, hits, deps } = site(adPage(buttons(["Supprimer"])), listing([]));
    cdp.url = `https://www.leboncoin.fr/ad/informatique/${OTHER}`;
    cdp.load(adPage(buttons(["Supprimer"])));
    expect((await runDelete(root, "ad", { yes: true }, deps)).reason).toBe("control-not-found");
    expect(hits.filter((h) => h.startsWith("Supprimer"))).toEqual([]);
  });

  it("refuses an annonce whose id and URL name two different ads", async () => {
    const { root } = setup({ leboncoin_url: `https://www.leboncoin.fr/ad/informatique/${OTHER}` });
    const { hits, deps } = site(adPage(buttons(["Supprimer"])), listing([]));
    await expect(runDelete(root, "ad", { yes: true }, deps)).rejects.toThrow(new RegExp(`${ID}.*${OTHER}|${OTHER}.*${ID}`));
    expect(hits).toEqual([]);
  });
});

describe("a status changes only on a proof about the targeted listing", () => {
  it("an ineffective « Pause » is not proven by another listing's « Réactiver »", async () => {
    const { dir, root } = setup();
    const { hits, deps } = site(adPage(""), listing([theirs("Réactiver"), ours("Pause")]));
    const res = await runDeactivate(root, "ad", { yes: true }, deps);
    expect(hits).toEqual([`Pause@${ID}`]);
    expect(res).toMatchObject({ ok: false, reason: "unconfirmed" });
    expect(parseAnnonce(dir).status).toBe("published");
  });

  it("nor by a sentence in another listing's card, nor by one that was already on the page", async () => {
    for (const list of [
      listing([theirs("Réactiver"), ours("Pause")]).replace("</li>", "<p>Cette annonce est en pause</p></li>"),
      listing([ours("Pause")], '<div role="status">Votre annonce « Vélo de course » a été mise en pause.</div>'),
    ]) {
      const { dir, root } = setup();
      const { deps } = site(adPage(""), list);
      expect((await runDeactivate(root, "ad", { yes: true }, deps)).reason).toBe("unconfirmed");
      expect(parseAnnonce(dir).status).toBe("published");
    }
  });

  it("is proven when the target's own control flips", async () => {
    const { dir, root } = setup();
    const { deps } = site(adPage(""), listing([theirs("Pause"), ours("Pause")]), (_l, where) =>
      where === ID ? listing([theirs("Pause"), ours("Réactiver")]) : undefined,
    );
    expect(await runDeactivate(root, "ad", { yes: true }, deps)).toMatchObject({ ok: true, proof: "control-flipped" });
    expect(parseAnnonce(dir).status).toBe("paused");
  });
});

describe("--dry-run on every command that changes an ad", () => {
  const all = ["Supprimer", "Modifier", "Pause", "Réactiver", "Marquer comme vendu", "Remonter"];
  const commands = [
    ["delete", runDelete, "published"],
    ["edit", runEdit, "published"],
    ["renew", runRenew, "published"],
    ["mark-sold", runMarkSold, "published"],
    ["deactivate", runDeactivate, "published"],
    ["reactivate", runReactivate, "paused"],
  ] as const;
  for (const [name, runCommand, status] of commands) {
    it(`${name}: finds the control, asks nothing, clicks nothing, writes nothing — even with --yes`, async () => {
      for (const yes of [true, false]) {
        const { dir, root } = setup({ status });
        const before = readFileSync(join(dir, "annonce.md"), "utf8");
        const confirm = vi.fn(async () => true);
        const { hits, deps } = site(adPage(""), listing([theirs(...all), ours(...all)]));
        const res = await runCommand(root, "ad", { yes, dryRun: true }, { ...deps, confirm });
        expect(res).toMatchObject({ ok: false, reason: "dry-run", place: "my-ads" });
        expect(hits).toEqual([]);
        expect(confirm).not.toHaveBeenCalled();
        expect(readFileSync(join(dir, "annonce.md"), "utf8")).toBe(before);
        expect(readdirSync(dir)).toEqual(["annonce.md"]);
      }
    });
  }

  it("says so when no control is certainly this ad's", async () => {
    const { dir, root } = setup();
    const { hits, deps } = site(adPage(""), listing([theirs(...all)]));
    expect(await runDelete(root, "ad", { dryRun: true }, deps)).toMatchObject({ ok: false, reason: "control-not-found" });
    expect(hits).toEqual([]);
    expect(existsSync(join(dir, "delete-unconfirmed.png"))).toBe(false);
  });
});
