import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../cli";

const skill = readFileSync("SKILL.md", "utf8");

describe("SKILL.md", () => {
  it("stays short: what every run needs, the rest in references/", () => {
    expect(Buffer.byteLength(skill)).toBeLessThan(10_000);
    expect(/^description: (.+)$/m.exec(skill)?.[1]?.length).toBeLessThan(400);
  });

  it("names only commands and files that exist", () => {
    for (const [, command] of skill.matchAll(/^\| `([a-z-]+)/gm)) expect(COMMANDS).toContain(command);
    for (const [file] of skill.matchAll(/references\/[a-z-]+\.md/g)) expect(existsSync(file), file).toBe(true);
  });
});
