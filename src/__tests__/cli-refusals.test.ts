import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ connections: 0, cdp: null as unknown }));
vi.mock("../browser", () => ({
  connectAndNavigate: async () => {
    state.connections++;
    return state.cdp;
  },
  waitForPageReady: async () => {},
}));
vi.mock("../utils", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, delay: () => Promise.resolve() };
});

import { COMMANDS, main } from "../cli";
import { DomCDP } from "./helpers/dom-cdp";

const AD_URL = "https://www.leboncoin.fr/ad/ordinateurs/1234567";
let root: string;

beforeEach(() => {
  state.connections = 0;
  state.cdp = null;
  process.env.LBC_SCRAPER_HOME = mkdtempSync(join(tmpdir(), "lbc-home-"));
  root = mkdtempSync(join(tmpdir(), "lbc-refuse-"));
  cpSync(resolve(__dirname, "../../assets/example-annonce"), join(root, "a"), { recursive: true });
});

async function run(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const spies = [
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`__exit__:${code ?? 0}`);
    }) as never),
    vi.spyOn(process.stdout, "write").mockImplementation((c) => !!(out += String(c))),
    vi.spyOn(process.stderr, "write").mockImplementation((c) => !!(err += String(c))),
  ];
  try {
    await main([...argv, "--annonces-dir", root]);
    return { code: 0, out, err };
  } catch (e) {
    const m = /^__exit__:(\d+)$/.exec((e as Error).message);
    if (m) return { code: Number(m[1]), out, err };
    throw e;
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

const markdown = () => readFileSync(join(root, "a", "annonce.md"), "utf8");
function publishExample(): void {
  const file = join(root, "a", "annonce.md");
  writeFileSync(file, markdown().replace(/^status: draft$/m, `status: published\nleboncoin_id: "1234567"\nleboncoin_url: "${AD_URL}"`));
}

/** One flag that exists, on a command that has no use for it. */
const MISPLACED: Record<string, string[]> = {
  new: ["--dry-run"],
  comparables: ["--dry-run"],
  validate: ["--yes"],
  inspect: ["--dry-run"],
  publish: ["--force"],
  delete: ["--strict"],
  edit: ["--shots"],
  renew: ["--no-screenshot"],
  "mark-sold": ["--diagnostic"],
  deactivate: ["--status", "paused"],
  reactivate: ["--force"],
  list: ["--dry-run"],
  status: ["--yes"],
  "cu-sheet": ["--dry-run"],
  open: ["--dry-run"],
  record: ["--dry-run"],
  doctor: ["--dry-run"],
  login: ["--dry-run"],
  auth: ["--yes"],
  scrape: ["--dry-run"],
};
const NO_SLUG = new Set(["list", "status", "login", "auth", "scrape", "doctor", "open"]);

describe("a flag the command does not support is refused before anything happens", () => {
  it("covers every command", () => {
    expect(Object.keys(MISPLACED).sort()).toEqual([...COMMANDS].sort());
  });

  for (const [command, flag] of Object.entries(MISPLACED)) {
    it(`${command} ${flag.join(" ")}`, async () => {
      publishExample();
      const before = markdown();
      const url = command === "record" ? ["--url", AD_URL, "--status", "sold"] : [];
      const r = await run(command, ...(NO_SLUG.has(command) ? [] : ["a"]), ...url, ...flag);
      expect(r.code).toBe(1);
      expect(r.err).toContain(`${flag[0]} is not supported by \`${command}\``);
      expect(state.connections).toBe(0);
      expect(markdown()).toBe(before);
    });
  }

  it("refuses an extra argument, a value that is not a number, contradictory flags and an empty value", async () => {
    publishExample();
    for (const argv of [
      ["delete", "a", "b", "--yes"],
      ["publish", "a", "--timeout-submit", "10s"],
      ["scrape", "--max-pages", "2x"],
      ["scrape", "--search-only", "--with-details"],
      ["delete", "a", "--dry-run", "--reset-profile"],
      ["scrape", "--query", ""],
      ["renew"],
    ]) {
      expect((await run(...argv)).code, argv.join(" ")).toBe(1);
    }
    expect(state.connections).toBe(0);
  });
});

describe("--dry-run through the CLI", () => {
  it("delete a --yes --dry-run clicks nothing and leaves the ad published (exit 0)", async () => {
    publishExample();
    const before = markdown();
    const cdp = new DomCDP(
      '<html><body><header><a href="/account/private/home" aria-label="Mon compte">M</a></header><main><h1>MacBook</h1><button type="button">Supprimer</button></main></body></html>',
      { url: AD_URL, onClick: () => "<html><body><p>Votre annonce a bien été supprimée.</p></body></html>" },
    );
    state.cdp = cdp;
    const r = await run("delete", "a", "--yes", "--dry-run", "--json");
    expect(cdp.clicks).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('"reason": "dry-run"');
    expect(markdown()).toBe(before);
  });
});

describe("prices are read whole or refused", () => {
  it.each([
    ["259 000", "259000"],
    ["259\u202f000\u00a0€", "259000"],
    ["1.250,50", "1250.5"],
  ])("new --price %j", async (raw, written) => {
    expect((await run("new", "p", "--title", "Maison", "--price", raw)).code).toBe(0);
    expect(readFileSync(join(root, "p", "annonce.md"), "utf8")).toContain(`price: ${written}\n`);
  });

  it("refuses « 259k » and creates nothing", async () => {
    const r = await run("new", "p", "--price", "259k");
    expect(r.code).toBe(1);
    expect(() => readFileSync(join(root, "p", "annonce.md"))).toThrow();
  });

  it("refuses --attributes that are not k=v pairs", async () => {
    expect((await run("new", "p", "--attributes", "brand=Apple,oops")).code).toBe(1);
  });
});

describe("record keeps the identity of the listing", () => {
  it("refuses the URL of another ad", async () => {
    publishExample();
    const before = markdown();
    const r = await run("record", "a", "--url", "https://www.leboncoin.fr/ad/ordinateurs/7654321", "--status", "sold");
    expect(r.code).toBe(1);
    expect(r.err).toContain("7654321");
    expect(markdown()).toBe(before);
  });
});

it("record also refuses it when annonce.md only has the URL", async () => {
  publishExample();
  writeFileSync(join(root, "a", "annonce.md"), markdown().replace(/^leboncoin_id: .*\n/m, ""));
  const before = markdown();
  const r = await run("record", "a", "--url", "https://www.leboncoin.fr/ad/ordinateurs/7654321", "--status", "sold");
  expect(r.code).toBe(1);
  expect(markdown()).toBe(before);
  expect((await run("record", "a", "--url", AD_URL, "--status", "sold")).code).toBe(0);
});

describe("a partial scrape is not a success", () => {
  const search = (ids: number[], total: number) =>
    `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      buildId: "b1",
      props: {
        pageProps: {
          searchData: {
            total,
            max_pages: 100,
            ads: ids.map((id) => ({ list_id: id, subject: `Ad ${id}`, url: `https://www.leboncoin.fr/ad/x/${id}`, price: [id % 1000] })),
          },
        },
      },
    })}</script></body></html>`;

  /** Page 1 loads; the data route and every later navigation fail, as on a cut connection. */
  function brokenSite(total: number): DomCDP {
    const cdp = new DomCDP(search([1000001, 1000002], total), { url: "https://www.leboncoin.fr/recherche?text=x" });
    const send = cdp.send.bind(cdp);
    cdp.send = async (method, params) => (method === "Page.navigate" ? { errorText: "net::ERR_CONNECTION_RESET" } : send(method, params));
    return cdp;
  }

  it("scrape: page 2 unreachable and details failing → exit 2, every failure listed, what was read is kept", async () => {
    const out = join(root, "out");
    mkdirSync(out);
    state.cdp = brokenSite(36);
    const r = await run("scrape", "-q", "text=x", "-o", "s", "-d", "--rate-limit", "0", "--output-dir", out, "--json");
    expect(r.code).toBe(2);
    expect(r.out + r.err).not.toContain("All tasks completed successfully");
    expect(JSON.parse(readFileSync(join(out, "s.json"), "utf8"))).toHaveLength(2);
    const failed = JSON.parse(readFileSync(join(out, "failed_s.json"), "utf8")) as { url: string; error: string }[];
    expect(failed.map((f) => f.url)).toEqual([
      expect.stringContaining("page=2"),
      "https://www.leboncoin.fr/ad/x/1000001",
      "https://www.leboncoin.fr/ad/x/1000002",
    ]);
    expect(failed[0]?.error).toContain("ERR_CONNECTION_RESET");
  });

  it("scrape: everything read → exit 0 and no failure list", async () => {
    const out = join(root, "out");
    mkdirSync(out);
    writeFileSync(join(out, "failed_s.json"), "[]");
    state.cdp = brokenSite(2);
    expect((await run("scrape", "-q", "text=x", "-o", "s", "--output-dir", out)).code).toBe(0);
    expect(() => readFileSync(join(out, "failed_s.json"))).toThrow();
  });

  it("scrape --with-details: another ad's details, or an ad without a URL, are failures", async () => {
    const out = join(root, "out");
    mkdirSync(out);
    const page = search([1000001, 1000002], 2).replace("https://www.leboncoin.fr/ad/x/1000002", "").replace('"buildId":"b1",', "");
    state.cdp = new DomCDP(page, {
      url: "https://www.leboncoin.fr/recherche?text=x",
      // The ad is gone: its page only holds a similar one.
      onNavigate: () =>
        `<html><body><script type="application/json">${JSON.stringify({ similar: { list_id: 7654321, subject: "Autre" } })}</script></body></html>`,
    });
    const r = await run("scrape", "-q", "text=x", "-o", "s", "-d", "--output-dir", out);
    expect(r.code).toBe(2);
    expect(JSON.parse(readFileSync(join(out, "details_s.json"), "utf8"))).toEqual([]);
    const failed = JSON.parse(readFileSync(join(out, "failed_s.json"), "utf8")) as { url: string; error: string }[];
    expect(failed.map((f) => f.error).join("\n")).toMatch(/1000002[\s\S]*7654321|7654321[\s\S]*1000002/);
  });

  it("scrape --with-details: a search without results does not leave the details of the last one", async () => {
    const out = join(root, "out");
    mkdirSync(out);
    writeFileSync(join(out, "details_s.json"), '[{"list_id":1}]');
    writeFileSync(join(out, "s.json"), "[]");
    state.cdp = new DomCDP(search([], 0));
    expect((await run("scrape", "-q", "text=x", "-o", "s", "--details-only", "--output-dir", out)).code).toBe(0);
    expect(JSON.parse(readFileSync(join(out, "details_s.json"), "utf8"))).toEqual([]);
  });

  it("scrape --rate-limit 0 is applied, not read as « not given »", async () => {
    const { config } = await import("../config");
    const out = join(root, "out");
    mkdirSync(out);
    config.scraping.rateLimit = 1000;
    state.cdp = brokenSite(2);
    await run("scrape", "-q", "text=x", "-o", "s", "--rate-limit", "0", "--output-dir", out);
    expect(config.scraping.rateLimit).toBe(0);
  });

  it("comparables: same, and an ad without details keeps its search data", async () => {
    state.cdp = brokenSite(2);
    const r = await run("comparables", "a", "--with-details", "--json");
    expect(r.code).toBe(2);
    expect(JSON.parse(readFileSync(join(root, "a", "comparables.json"), "utf8"))).toHaveLength(2);
    expect(r.out).toContain('"complete": false');
  });
});
