import { Readable } from "node:stream";
import { expect, test } from "vitest";
import { promptYesNo } from "../confirm";

const ask = (typed: string) => promptYesNo("Delete? [y/N] ", Readable.from(typed ? [typed] : []));

test("only an explicit yes confirms", async () => {
  expect(await ask("y\n")).toBe(true);
  expect(await ask("YES\n")).toBe(true);
  expect(await ask("n\n")).toBe(false);
  expect(await ask("\n")).toBe(false);
});

test("an input that ends without an answer is a no, not a prompt left pending", async () => {
  expect(await ask("")).toBe(false);
});
