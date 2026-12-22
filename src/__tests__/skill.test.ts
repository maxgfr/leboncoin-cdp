import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../cli";

const SKILL_DIR = "skills/leboncoin";
const skill = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8");

describe("SKILL.md", () => {
  it("stays short: what every run needs, the rest in references/", () => {
    expect(Buffer.byteLength(skill)).toBeLessThan(10_000);
    expect(/^description: (.+)$/m.exec(skill)?.[1]?.length).toBeLessThan(400);
  });

  it("names only commands and files that exist", () => {
    for (const [, command] of skill.matchAll(/^\| `([a-z-]+)/gm)) expect(COMMANDS).toContain(command);
    for (const [file] of skill.matchAll(/references\/[a-z-]+\.md/g)) expect(existsSync(join(SKILL_DIR, file)), file).toBe(true);
  });

  it("is self-contained: the installed folder carries the same bundle and example as the package", () => {
    expect(existsSync("SKILL.md"), "a root SKILL.md makes `npx skills add` copy the whole repository").toBe(false);
    for (const file of ["scripts/leboncoin.mjs", "assets/example-annonce/annonce.md", "assets/example-annonce/photos/macbook.jpg"]) {
      expect(readFileSync(join(SKILL_DIR, file)).equals(readFileSync(file)), file).toBe(true);
    }
  });
});
