import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// Make every delay() instant so the polling loops don't slow the suite.
vi.mock("../utils", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, delay: () => Promise.resolve() };
});

import { parseAnnonce, writeAnnonce } from "../markdown";
import { runPublish } from "../publish";
import type { Annonce } from "../types";
import { DomCDP, fixture } from "./helpers/dom-cdp";

/**
 * The whole publish flow over the REAL deposit wizard pages captured live
 * (anonymized): step 1 (title + suggested categories) → step 2 (photos +
 * attributes) → step 3 (final review, whose « Continuer » submits). The page only
 * "publishes" if the engine clicks that final « Continuer » — which it must do
 * with --yes and must NOT do otherwise.
 */
function liveSite(opts: { publishedUrl?: string; startUrl?: string } = {}) {
  const state = { page: "step1", submitted: false };
  const cdp = new DomCDP(fixture("deposit-step-1-suggest.html"), {
    url: opts.startUrl,
    onClick: (label, _el, self) => {
      if (state.page === "step1" && /^Choix \d/.test(label)) {
        state.page = "step2";
        return fixture("deposit-step-2.html");
      }
      if (label === "Continuer" && state.page === "step2") {
        state.page = "step3";
        return fixture("deposit-step-3-review.html");
      }
      if (label === "Continuer" && state.page === "step3") {
        state.submitted = true;
        if (opts.publishedUrl) {
          self.url = opts.publishedUrl;
          return "<html><body><h1>Votre annonce est en ligne</h1></body></html>";
        }
      }
      return undefined;
    },
  });
  return { cdp, state };
}

const draft: Annonce = {
  slug: "ad",
  title: "MacBook Air M1 2020",
  category: "Vélos",
  price: 650,
  zipcode: "75012",
  address: "10 rue de Lyon, 75012 Paris",
  city: "Paris",
  condition: "Très bon état",
  attributes: { brand: "Apple" },
  photos: ["1.jpg", "2.jpg"],
  status: "draft",
  description: "MacBook Air M1, très bon état, vendu avec chargeur, batterie 92%.",
};

function setupDraft(over: Partial<Annonce> = {}): { dir: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), "lbc-pub-"));
  const dir = join(root, "ad");
  mkdirSync(join(dir, "photos"), { recursive: true });
  writeFileSync(join(dir, "photos", "1.jpg"), "");
  writeFileSync(join(dir, "photos", "2.jpg"), "");
  writeAnnonce(dir, { ...draft, ...over });
  return { dir, root };
}

describe("runPublish over the live wizard", () => {
  it("--yes walks every step, submits from the final step only, and writes back the ad id", async () => {
    const { dir, root } = setupDraft();
    const { cdp, state } = liveSite({ publishedUrl: "https://www.leboncoin.fr/ad/informatique/3138258318" });
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });

    expect(res.ok).toBe(true);
    expect(state.submitted).toBe(true);
    expect(res.leboncoin_id).toBe("3138258318");
    expect(res.report?.wizard).toMatchObject({ stop: "final", steps: 3 });
    expect(res.report?.uploadedPhotos).toBe(2);
    expect(cdp.uploaded).toHaveLength(2);

    const after = parseAnnonce(dir);
    expect(after.status).toBe("published");
    expect(after.leboncoin_id).toBe("3138258318");
    expect(existsSync(join(dir, "publish-preview.png"))).toBe(true);
  });

  it("semi-auto (default) parks on the final review and NEVER submits", async () => {
    const { dir, root } = setupDraft();
    const { cdp, state } = liveSite();
    const res = await runPublish(root, "ad", { timeoutSubmitMs: 10 }, { connect: async () => cdp as never });
    expect(state.page).toBe("step3");
    expect(state.submitted).toBe(false);
    expect(res.reason).toBe("not-published");
    expect(parseAnnonce(dir).status).toBe("draft");
  });

  it("stops waiting for the user when the browser tab is closed", async () => {
    const { dir, root } = setupDraft();
    const { cdp, state } = liveSite();
    // Closed once the form is filled: with the default 15 min timeout, only that can end the wait.
    Object.defineProperty(cdp, "closed", { get: () => state.page === "step3" });
    const res = await runPublish(root, "ad", {}, { connect: async () => cdp as never });
    expect(res.reason).toBe("not-published");
    expect(parseAnnonce(dir).status).toBe("draft");
  });

  it("--diagnostic fills + screenshots + saves HTML + reports missing, without submitting", async () => {
    const { dir, root } = setupDraft({ address: undefined });
    const { cdp, state } = liveSite();
    const res = await runPublish(root, "ad", { diagnostic: true }, { connect: async () => cdp as never });

    expect(res.reason).toBe("diagnostic");
    expect(res.missing).toEqual(expect.arrayContaining([expect.stringMatching(/^address \(missing in annonce — .*ask the user.*never invent.*Géolocaliser/)]));
    expect(res.report?.readiness?.blockers).toEqual([expect.stringMatching(/^required-fields \(missing: address\)/)]);
    expect(res.report?.wizard?.stop).toBe("final");
    expect(cdp.clicks.some((c) => /géolocaliser/i.test(c))).toBe(false);
    expect(state.submitted).toBe(false);
    expect(parseAnnonce(dir).status).toBe("draft");
    expect(existsSync(join(dir, "publish-preview.png"))).toBe(true);
    expect(existsSync(join(dir, "publish-preview.html"))).toBe(true);
  });

  it("surfaces a required field the annonce cannot fill (État) and writes every step to form-map.json", async () => {
    const { dir, root } = setupDraft({ condition: undefined });
    const { cdp } = liveSite();
    const res = await runPublish(root, "ad", { diagnostic: true }, { connect: async () => cdp as never });
    expect(res.report?.wizard?.stop).toBe("missing-required");
    expect(res.missing).toEqual(expect.arrayContaining([expect.stringMatching(/^État/)]));
    const map = JSON.parse(readFileSync(join(dir, "form-map.json"), "utf8"));
    expect(map.steps).toHaveLength(2);
    expect(map.steps[1].fields.some((f: { rhfName?: string }) => f.rhfName === "condition")).toBe(true);
  });

  it("writes push-readiness.json (ready on the final step)", async () => {
    const { dir, root } = setupDraft();
    const { cdp } = liveSite();
    const res = await runPublish(root, "ad", { diagnostic: true }, { connect: async () => cdp as never });
    expect(existsSync(join(dir, "push-readiness.json"))).toBe(true);
    expect(res.report?.readiness?.blockers).toEqual([]);
    expect(res.report?.readiness?.ready).toBe(true);
  });

  it("--shots captures one checkpoint per wizard step + element crops + the confirmation", async () => {
    const { dir, root } = setupDraft();
    const { cdp } = liveSite({ publishedUrl: "https://www.leboncoin.fr/ad/x/123456" });
    const res = await runPublish(root, "ad", { yes: true, shots: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(res.ok).toBe(true);
    for (const f of ["00-initial.png", "step-01.png", "step-02.png", "step-03.png", "20-prefilled.png", "30-confirmation.png", "elem-price.png"]) {
      expect(existsSync(join(dir, "shots", f))).toBe(true);
    }
    expect(res.report?.shots?.map((s) => s.name)).toEqual(expect.arrayContaining(["00-initial", "step-03", "30-confirmation"]));
  });

  it("--no-screenshot skips the capture", async () => {
    const { dir, root } = setupDraft();
    const { cdp } = liveSite({ publishedUrl: "https://www.leboncoin.fr/ad/x/999999" });
    await runPublish(root, "ad", { yes: true, screenshot: false, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(cdp.calls.some((c) => c.method === "Page.captureScreenshot")).toBe(false);
    expect(existsSync(join(dir, "publish-preview.png"))).toBe(false);
  });

  it("--yes refuses to submit when the wizard stopped before the final step", async () => {
    const { dir, root } = setupDraft({ condition: undefined });
    const { cdp, state } = liveSite({ publishedUrl: "https://www.leboncoin.fr/ad/x/1" });
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("form-error");
    expect(state.submitted).toBe(false);
    expect(parseAnnonce(dir).status).toBe("draft");
  });

  it("--strict refuses to submit while required fields are missing", async () => {
    const { root } = setupDraft({ condition: undefined });
    const { cdp, state } = liveSite();
    const res = await runPublish(root, "ad", { strict: true, yes: true, timeoutSubmitMs: 10 }, { connect: async () => cdp as never });
    expect(res.reason).toBe("incomplete");
    expect(state.submitted).toBe(false);
  });

  it("stops with login-required when redirected to the login page", async () => {
    const { root } = setupDraft();
    const { cdp } = liveSite({ startUrl: "https://auth.leboncoin.fr/login/?client_id=lbc-front-web" });
    const res = await runPublish(root, "ad", {}, { connect: async () => cdp as never });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("login-required");
  });

  it("hands off to computer use on a not-ok run: handoff.json with the step, missing fields + values, port; readiness points at it", async () => {
    const { dir, root } = setupDraft({ condition: undefined });
    const { cdp } = liveSite();
    const res = await runPublish(root, "ad", { timeoutSubmitMs: 10 }, { connect: async () => cdp as never, cdpPort: 41234 });
    expect(res.reason).toBe("not-published");
    const file = join(dir, "handoff.json");
    expect(res.handoff).toBe(file);
    const h = JSON.parse(readFileSync(file, "utf8"));
    expect(h).toMatchObject({
      reason: "not-published",
      wizard_stop: "missing-required",
      step: { index: 2 },
      cdp_port: 41234,
      driver_hint: "dev-browser --connect 41234",
      remaining_photos: [],
    });
    expect(h.missing).toEqual(expect.arrayContaining([expect.objectContaining({ field: "État", required: true, value: null })]));
    // Fields the wizard never reached carry the annonce value to type by hand.
    expect(h.missing).toEqual(expect.arrayContaining([expect.objectContaining({ field: "price", value: "650" })]));
    expect(h.blockers).toEqual(res.missing);
    expect(h.preview_png).toBe(join(dir, "publish-preview.png"));
    expect(JSON.parse(readFileSync(join(dir, "push-readiness.json"), "utf8")).handoff).toBe(file);
  });

  it("--strict (incomplete) also hands off; --diagnostic never writes handoff.json", async () => {
    const strict = setupDraft({ condition: undefined });
    const r1 = await runPublish(strict.root, "ad", { strict: true, timeoutSubmitMs: 10 }, { connect: async () => liveSite().cdp as never });
    expect(r1.reason).toBe("incomplete");
    expect(existsSync(join(strict.dir, "handoff.json"))).toBe(true);

    const diag = setupDraft({ condition: undefined });
    const r2 = await runPublish(diag.root, "ad", { diagnostic: true }, { connect: async () => liveSite().cdp as never });
    expect(r2.reason).toBe("diagnostic");
    expect(r2.handoff).toBeUndefined();
    expect(existsSync(join(diag.dir, "handoff.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(diag.dir, "push-readiness.json"), "utf8")).handoff).toBeNull();
  });

  it("removes a stale handoff.json on a successful publish", async () => {
    const { dir, root } = setupDraft();
    writeFileSync(join(dir, "handoff.json"), "{}");
    const { cdp } = liveSite({ publishedUrl: "https://www.leboncoin.fr/ad/informatique/3138258318" });
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(res.ok).toBe(true);
    expect(res.handoff).toBeUndefined();
    expect(existsSync(join(dir, "handoff.json"))).toBe(false);
  });

  it("refuses to publish a non-draft annonce", async () => {
    const { root } = setupDraft({ status: "published", leboncoin_id: "1" });
    const { cdp } = liveSite();
    await expect(runPublish(root, "ad", {}, { connect: async () => cdp as never })).rejects.toThrow(/only drafts/);
  });
});

it("refuses an unfinished description even with --yes before connecting", async () => {
  const { root } = setupDraft({ description: "Appartement lumineux proche tram. [TODO: DPE]" });
  const connect = vi.fn();
  await expect(runPublish(root, "ad", { yes: true }, { connect })).rejects.toThrow(/description.*placeholder/);
  expect(connect).not.toHaveBeenCalled();
});

describe("--dry-run", () => {
  it("clicks, types, uploads and writes nothing, even with --yes; it still names what is missing", async () => {
    const { dir, root } = setupDraft({ address: undefined });
    const files = () => readdirSync(dir, { recursive: true }).map(String).sort();
    const before = files();
    const { cdp, state } = liveSite();
    const html = () => cdp.document.body.innerHTML.replace(/ data-lbc-ref="[^"]*"/g, "");
    const values = () => Array.from(cdp.document.querySelectorAll<HTMLInputElement>("input, textarea")).map((e) => e.value);
    const [page, typed] = [html(), values()];
    const res = await runPublish(root, "ad", { dryRun: true, yes: true, shots: true }, { connect: async () => cdp as never });
    expect(res).toMatchObject({ ok: false, reason: "dry-run" });
    expect(res.missing).toEqual([expect.stringMatching(/^address \(missing in annonce/)]);
    expect(cdp.clicks).toEqual([]);
    expect(cdp.uploaded).toEqual([]);
    expect(html()).toBe(page);
    expect(values()).toEqual(typed);
    expect(state.page).toBe("step1");
    expect(files()).toEqual(before);
  });
});

describe("photos come from inside the listing folder only", () => {
  const PRIVATE = "private.jpg";
  function withPrivateFile(): { dir: string; root: string } {
    const s = setupDraft();
    writeFileSync(join(s.root, PRIVATE), "secret");
    return s;
  }
  const cases: [string, (dir: string) => void][] = [
    ["a path that climbs out of photos/", (dir) => writeAnnonce(dir, { ...draft, photos: ["../../private.jpg"] })],
    ["an absolute path", (dir) => writeAnnonce(dir, { ...draft, photos: [join(dir, "..", PRIVATE)] })],
    [
      "a link to a file outside, listed",
      (dir) => {
        symlinkSync(join(dir, "..", PRIVATE), join(dir, "photos", "3.jpg"));
        writeAnnonce(dir, { ...draft, photos: ["3.jpg"] });
      },
    ],
    [
      "a link to a file outside, picked up by an empty list",
      (dir) => {
        symlinkSync(join(dir, "..", PRIVATE), join(dir, "photos", "3.jpg"));
        writeAnnonce(dir, { ...draft, photos: [] });
      },
    ],
    [
      "photos/ itself linking outside",
      (dir) => {
        mkdirSync(join(dir, "..", "album"));
        renameSync(join(dir, "..", PRIVATE), join(dir, "..", "album", "1.jpg"));
        rmSync(join(dir, "photos"), { recursive: true });
        symlinkSync(join(dir, "..", "album"), join(dir, "photos"));
        writeAnnonce(dir, { ...draft, photos: ["1.jpg"] });
      },
    ],
  ];
  for (const [name, arrange] of cases) {
    it(`refuses ${name}, before any browser opens`, async () => {
      const { dir, root } = withPrivateFile();
      arrange(dir);
      const connect = vi.fn(async () => liveSite().cdp as never);
      await expect(runPublish(root, "ad", { yes: true, timeoutSubmitMs: 10 }, { connect })).rejects.toThrow(/photo/);
      expect(connect).not.toHaveBeenCalled();
    });
  }

  it("checks again when the files are handed to the page", async () => {
    const { dir, root } = withPrivateFile();
    const { cdp, state } = liveSite();
    const connect = async () => {
      // Swapped after the first check, while the browser starts.
      rmSync(join(dir, "photos", "1.jpg"));
      symlinkSync(join(root, PRIVATE), join(dir, "photos", "1.jpg"));
      return cdp as never;
    };
    await expect(runPublish(root, "ad", { yes: true, timeoutSubmitMs: 10 }, { connect })).rejects.toThrow(/outside the listing folder/);
    expect(cdp.uploaded).toEqual([]);
    expect(state.submitted).toBe(false);
  });

  it("accepts a link that stays inside the listing folder", async () => {
    const { dir, root } = setupDraft();
    renameSync(join(dir, "photos", "1.jpg"), join(dir, "original.jpg"));
    symlinkSync(join("..", "original.jpg"), join(dir, "photos", "1.jpg"));
    const { cdp } = liveSite();
    await runPublish(root, "ad", { diagnostic: true }, { connect: async () => cdp as never });
    expect(cdp.uploaded).toHaveLength(2);
  });
});

describe("the price on the form", () => {
  /** The live wizard, with a price field that rewrites what is typed. */
  function priceField(rewrite: (typed: string) => string) {
    const site = liveSite({ publishedUrl: "https://www.leboncoin.fr/ad/x/3138258318" });
    const load = site.cdp.load.bind(site.cdp);
    site.cdp.load = (html: string) => {
      load(html);
      site.cdp.document.querySelector('[name="price_cents"]')?.addEventListener("input", (e) => {
        const el = e.target as HTMLInputElement;
        el.value = rewrite(el.value);
      });
    };
    return site;
  }

  it("--yes refuses to submit another amount than annonce.md's", async () => {
    const { root } = setupDraft({ price: 259000 });
    const { cdp, state } = priceField((v) => v.slice(0, 3));
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 10 }, { connect: async () => cdp as never });
    expect(res).toMatchObject({ ok: false, reason: "form-error", error: expect.stringContaining("259000") });
    expect(state.submitted).toBe(false);
  });

  it("takes « 259 000 € » as the amount it typed", async () => {
    const { root } = setupDraft({ price: 259000 });
    const { cdp, state } = priceField((v) => `${v.replace(/\D/g, "").replace(/(?<=\d)(?=(\d{3})+$)/g, "\u202f")}\u00a0€`);
    await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(state.submitted).toBe(true);
  });
});

it("keeps what was edited in annonce.md while it waited for the user to submit", async () => {
  const { dir, root } = setupDraft();
  const url = "https://www.leboncoin.fr/ad/informatique/3138258318";
  const { cdp, state } = liveSite();
  Object.defineProperty(cdp, "closed", {
    get: () => {
      // The user corrects the price in the form and in annonce.md, then submits.
      if (state.page === "step3" && cdp.url !== url) {
        writeAnnonce(dir, { ...parseAnnonce(dir), price: 600 });
        cdp.url = url;
        cdp.load("<html><body><h1>Votre annonce est en ligne</h1></body></html>");
      }
      return false;
    },
  });
  const res = await runPublish(root, "ad", { timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
  expect(res).toMatchObject({ ok: true, leboncoin_id: "3138258318" });
  expect(parseAnnonce(dir)).toMatchObject({ status: "published", leboncoin_id: "3138258318", price: 600 });
});

describe("the published ad is ours, or it is not recorded", () => {
  /** After the submission, the tab shows `html` at `url`. */
  function landsOn(url: string, html: string) {
    const { cdp, state } = liveSite({ publishedUrl: url });
    const load = cdp.load.bind(cdp);
    cdp.load = (page: string) => load(page.includes("Votre annonce est en ligne") ? html : page);
    return { cdp, state };
  }
  const CONFIRMATION = "https://www.leboncoin.fr/deposer-une-annonce/confirmation";

  it("another person's ad page is not a proof", async () => {
    const { dir, root } = setupDraft();
    const { cdp } = landsOn("https://www.leboncoin.fr/ad/velos/7654321", "<html><body><h1>Vélo de course</h1></body></html>");
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 20 }, { connect: async () => cdp as never });
    expect(res.reason).toBe("not-published");
    expect(parseAnnonce(dir).status).toBe("draft");
  });

  it("on the confirmation page, takes the link that carries our title, not the first one", async () => {
    const { dir, root } = setupDraft();
    const { cdp } = landsOn(
      CONFIRMATION,
      `<html><body><h1>Merci !</h1><ul><li><a href="/ad/velos/7654321">Vélo de course</a></li><li><a href="/ad/ordinateurs/3138258318">${draft.title}</a></li></ul></body></html>`,
    );
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(res).toMatchObject({ ok: true, leboncoin_id: "3138258318" });
    expect(parseAnnonce(dir).leboncoin_id).toBe("3138258318");
  });

  it("does not take a longer title that contains ours", async () => {
    const { dir, root } = setupDraft();
    const { cdp } = landsOn(
      CONFIRMATION,
      `<html><body><h1>Merci !</h1><ul><li><a href="/ad/accessoires/7654321"><span>Coque pour ${draft.title} Pro</span><span>15 €</span></a></li></ul></body></html>`,
    );
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(res.ok).toBe(true);
    expect(parseAnnonce(dir)).toMatchObject({ status: "published", leboncoin_id: undefined });
  });

  it("knows our card or our link whatever else they say", async () => {
    for (const card of [
      `<a href="/ad/ordinateurs/3138258318"><p>${draft.title}</p><p>650 €</p><p>Paris 75012</p></a>`,
      `<a href="/ad/ordinateurs/3138258318">Voir votre annonce « ${draft.title} »</a>`,
      `<h3>${draft.title}</h3><a href="/ad/ordinateurs/3138258318">Voir</a>`,
      `<a href="/ad/ordinateurs/3138258318" aria-label="Voir l'annonce : ${draft.title}"><img alt=""></a>`,
    ]) {
      const { dir, root } = setupDraft();
      const { cdp } = landsOn(CONFIRMATION, `<html><body><h1>Merci !</h1><ul><li>${card}</li></ul></body></html>`);
      await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
      expect(parseAnnonce(dir).leboncoin_id, card).toBe("3138258318");
    }
  });

  it("records no id when the confirmation page only links other ads", async () => {
    const { dir, root } = setupDraft();
    const { cdp } = landsOn(CONFIRMATION, '<html><body><h1>Merci !</h1><a href="/ad/velos/7654321">Vélo de course</a></body></html>');
    const res = await runPublish(root, "ad", { yes: true, timeoutSubmitMs: 5_000 }, { connect: async () => cdp as never });
    expect(res.ok).toBe(true);
    expect(parseAnnonce(dir)).toMatchObject({ status: "published", leboncoin_id: undefined, leboncoin_url: undefined });
  });
});
