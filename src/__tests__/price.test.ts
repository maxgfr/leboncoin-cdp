import { describe, expect, it } from "vitest";
import { parsePrice } from "../price";

describe("parsePrice", () => {
  it.each([
    ["650", 650],
    ["0", 0],
    ["259 000", 259000],
    ["259 000 €", 259000],
    ["259\u202f000\u00a0€", 259000],
    ["1\u00a0259\u00a0000", 1259000],
    ["1.250,50", 1250.5],
    ["1 250,5", 1250.5],
    ["1.250", 1250],
    ["1,250.50", 1250.5],
    ["1250.50 euros", 1250.5],
    ["€650", 650],
  ])("reads %j whole", (raw, value) => {
    expect(parsePrice(raw)).toBe(value);
  });

  it.each(["", "abc", "259k", "12 34", "1.250.5", "1 250 00", "-5", "650 / mois", "1e3", "0x10", "650 € 700", "1.25.0,5", "99999999999999999999"])(
    "refuses %j",
    (raw) => {
      expect(parsePrice(raw)).toBeNull();
    },
  );
});
