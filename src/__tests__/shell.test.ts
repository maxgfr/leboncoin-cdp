import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ownBrowserComparables } from "../comparables-own";
import { type CuActionSheet, runCuSheet } from "../computer-use";
import { parseAnnonce, writeAnnonce } from "../markdown";

/** Run a generated command in a real shell where `leboncoin` prints its arguments: what the CLI would receive. */
function received(command: string): string[] {
  const out = execFileSync("/bin/sh", ["-c", `leboncoin() { printf '%s\\0' "$@"; }\n${command}`], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.split("\0").slice(0, -1);
}

function setup(url: string, slug = "ex"): string {
  const root = mkdtempSync(join(tmpdir(), "lbc sh'ell-"));
  cpSync(resolve(__dirname, "../../assets/example-annonce"), join(root, slug), { recursive: true });
  const dir = join(root, slug);
  writeAnnonce(dir, { ...parseAnnonce(dir), status: "published", leboncoin_id: "1234567", leboncoin_url: url });
  return root;
}

describe("generated commands survive the shell", () => {
  it.each([
    "https://www.leboncoin.fr/ad/informatique/1234567?source=share&medium=link",
    "https://www.leboncoin.fr/ad/informatique/1234567?q=a'b;echo $(id)`id`",
    "https://www.leboncoin.fr/ad/informatique/1234567",
  ])("record --url %s", (url) => {
    const sheet = runCuSheet(setup(url), "ex", "mark-sold").sheet as CuActionSheet;
    expect(received(sheet.record)).toEqual(["record", "ex", "--url", url, "--status", "sold"]);
  });

  it("quotes the placeholder too, so the URL pasted over it is an argument", () => {
    const root = setup("");
    const dir = join(root, "ex");
    writeAnnonce(dir, { ...parseAnnonce(dir), leboncoin_url: undefined, leboncoin_id: undefined });
    const { record } = runCuSheet(root, "ex", "mark-sold").sheet as CuActionSheet;
    expect(received(record.replace("<ad url>", "https://www.leboncoin.fr/ad/x/1?a=b&c=d"))).toContain("https://www.leboncoin.fr/ad/x/1?a=b&c=d");
  });

  it("comparables --import <path with a space and a quote>", () => {
    const root = setup("https://www.leboncoin.fr/ad/informatique/1234567");
    const plan = ownBrowserComparables(root, "ex");
    expect(received(plan.import)).toEqual(["comparables", "ex", "--import", plan.save_to]);
  });

  it("quotes a folder name used as a slug in every command of both sheets", () => {
    const root = setup("https://www.leboncoin.fr/ad/informatique/1234567");
    renameSync(join(root, "ex"), join(root, "my ad & co"));
    const action = runCuSheet(root, "my ad & co", "delete");
    writeAnnonce(join(root, "my ad & co"), { ...parseAnnonce(join(root, "my ad & co")), status: "draft", leboncoin_id: undefined, leboncoin_url: undefined });
    const publish = runCuSheet(root, "my ad & co");
    for (const r of [action, publish]) {
      const commands = [...readFileSync(r.path as string, "utf8").matchAll(/`(leboncoin [a-z-]+ [^`]*my ad[^`]*)`/g)].map((m) => m[1] as string);
      expect(commands.length).toBeGreaterThan(1);
      for (const c of commands) expect(received(c)[1], c).toBe("my ad & co");
    }
  });
});
