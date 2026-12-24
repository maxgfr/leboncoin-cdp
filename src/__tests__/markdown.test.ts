import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANNONCE_FILENAME,
  listAnnonces,
  listPhotoFiles,
  parseAnnonce,
  PLACEHOLDER_BODY,
  resolvePhotoPaths,
  scaffoldAnnonce,
  serializeAnnonce,
  updateAnnonce,
  writeAnnonce,
} from "../markdown";
import type { Annonce } from "../types";

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "lbc-md-"));
}

const sample: Annonce = {
  slug: "macbook-air-m1",
  title: "MacBook Air M1 2020 256 Go",
  category: "Informatique",
  price: 650,
  zipcode: "75012",
  city: "Paris",
  address: "12 rue de Charenton, 75012 Paris",
  condition: "Très bon état",
  shipping: true,
  attributes: { brand: "Apple", model: "MacBook Air M1", storage: "256 Go" },
  photos: ["1.jpg", "2.jpg"],
  status: "draft",
  description: "MacBook Air M1 en très bon état, batterie 92%, vendu avec chargeur d'origine.",
};

describe("serializeAnnonce / parseAnnonce", () => {
  it("round-trips attribute keys copied from form-map.json labels (accents, apostrophes, spaces)", () => {
    const dir = join(scratch(), "labels");
    mkdirSync(dir, { recursive: true });
    const attributes = { brand: "Apple", "Taille d'écran": "12 à 14", Kilométrage: "120000" };
    writeAnnonce(dir, { ...sample, attributes });
    expect(parseAnnonce(dir).attributes).toEqual(attributes);
  });

  it("round-trips a full annonce", () => {
    const dir = join(scratch(), sample.slug);
    mkdirSync(dir, { recursive: true });
    writeAnnonce(dir, sample);
    const parsed = parseAnnonce(dir);
    expect(parsed).toEqual(sample);
  });

  it("round-trips empty attributes and photos as {} / []", () => {
    const dir = join(scratch(), "empty");
    mkdirSync(dir, { recursive: true });
    const a: Annonce = { ...sample, slug: "empty", attributes: {}, photos: [], city: undefined, address: undefined, condition: undefined, shipping: undefined };
    writeAnnonce(dir, a);
    const text = readFileSync(join(dir, ANNONCE_FILENAME), "utf8");
    expect(text).toContain("attributes: {}");
    expect(text).toContain("photos: []");
    expect(text).not.toContain("city:");
    expect(text).not.toContain("address:");
    const parsed = parseAnnonce(dir);
    expect(parsed.attributes).toEqual({});
    expect(parsed.photos).toEqual([]);
    expect(parsed.city).toBeUndefined();
  });

  it("preserves a published status transition with leboncoin ids", () => {
    const dir = join(scratch(), "pub");
    mkdirSync(dir, { recursive: true });
    const a: Annonce = {
      ...sample,
      slug: "pub",
      status: "published",
      leboncoin_id: "3138258318",
      leboncoin_url: "https://www.leboncoin.fr/ad/informatique/3138258318",
      published_at: "2026-06-15T10:00:00.000Z",
    };
    writeAnnonce(dir, a);
    const parsed = parseAnnonce(dir);
    expect(parsed.status).toBe("published");
    expect(parsed.leboncoin_id).toBe("3138258318");
    expect(parsed.leboncoin_url).toBe("https://www.leboncoin.fr/ad/informatique/3138258318");
    expect(parsed.published_at).toBe("2026-06-15T10:00:00.000Z");
  });

  it("escapes quotes and backslashes in strings", () => {
    const dir = join(scratch(), "q");
    mkdirSync(dir, { recursive: true });
    const a: Annonce = { ...sample, slug: "q", title: 'Disque 1To "neuf" \\ scellé', attributes: { note: 'a "b" c' } };
    writeAnnonce(dir, a);
    const parsed = parseAnnonce(dir);
    expect(parsed.title).toBe('Disque 1To "neuf" \\ scellé');
    expect(parsed.attributes.note).toBe('a "b" c');
  });

  it("throws on a file with no frontmatter", () => {
    const dir = join(scratch(), "bad");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANNONCE_FILENAME), "just text, no frontmatter");
    expect(() => parseAnnonce(dir)).toThrow(/frontmatter/);
  });
});

describe("frontmatter inline comments", () => {
  function parseText(fm: string) {
    const dir = join(scratch(), "c");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANNONCE_FILENAME), `---\n${fm}\n---\n\nBody text.\n`);
    return parseAnnonce(dir);
  }

  it("strips a comment after a quoted scalar and after an unquoted number", () => {
    const a = parseText(['category: "Ordinateurs"   # the site category', "price: 650   # euros", 'zipcode: "75012" # cp'].join("\n"));
    expect(a.category).toBe("Ordinateurs");
    expect(a.price).toBe(650);
    expect(a.zipcode).toBe("75012");
  });

  it("keeps a # inside quotes and a # with no whitespace before it", () => {
    const a = parseText(
      ['title: "Livre C # avancé"  # note', "category: C#", "leboncoin_url: https://www.leboncoin.fr/ad/x/123#top", "city: 'Saint-Ouen # 2'"].join("\n"),
    );
    expect(a.title).toBe("Livre C # avancé");
    expect(a.category).toBe("C#");
    expect(a.leboncoin_url).toBe("https://www.leboncoin.fr/ad/x/123#top");
    expect(a.city).toBe("Saint-Ouen # 2");
  });

  it("ignores full-line comments, and comments on nested attribute lines and list items", () => {
    const a = parseText(
      [
        "# a full-line comment",
        'title: "Vélo"',
        "attributes:   # category fields",
        "  # a comment inside the block",
        '  brand: "Apple"   # technical key',
        "  Kilométrage: 120000 # km",
        "photos:",
        '  - "a.jpg"  # cover',
        "  - b.jpg # second",
        "status: draft # local state",
      ].join("\n"),
    );
    expect(a.title).toBe("Vélo");
    expect(a.attributes).toEqual({ brand: "Apple", Kilométrage: "120000" });
    expect(a.photos).toEqual(["a.jpg", "b.jpg"]);
    expect(a.status).toBe("draft");
  });

  it("round-trips values containing # unchanged through serialize/parse", () => {
    const dir = join(scratch(), "hash");
    mkdirSync(dir, { recursive: true });
    const a: Annonce = { ...sample, slug: "hash", title: "Livre C # et F# — tome #2", attributes: { langage: "C# # .NET" } };
    writeAnnonce(dir, a);
    expect(parseAnnonce(dir)).toEqual(a);
  });
});

describe("updateAnnonce", () => {
  const owned = [
    "---",
    "# ask 700, accept 650",
    "price: 650 # last price",
    'title: "Vélo"',
    "bought_at: 2021",
    "attributes:",
    "  Marque: Btwin   # on the frame",
    "status: draft  # local state",
    "",
    "# photos: the owner's own order",
    "photos: [b.jpg, a.jpg]",
    "---",
    "",
    "Description.",
    "",
  ];
  const write = (lines: string[], eol = "\n") => {
    const dir = join(scratch(), "owned");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ANNONCE_FILENAME), lines.join(eol));
    return dir;
  };
  const text = (dir: string) => readFileSync(join(dir, ANNONCE_FILENAME), "utf8");
  const status = owned.indexOf("status: draft  # local state");

  it.each(["\n", "\r\n"])("changes only the lines it sets: comments, unknown keys and layout stay (%j)", (eol) => {
    const dir = write(owned, eol);
    updateAnnonce(dir, { status: "published", leboncoin_url: "https://www.leboncoin.fr/ad/velos/1#x", leboncoin_id: "1", published_at: "2026-01-01" });
    const state = [
      "status: published # local state",
      'leboncoin_id: "1"',
      'leboncoin_url: "https://www.leboncoin.fr/ad/velos/1#x"',
      'published_at: "2026-01-01"',
    ];
    expect(text(dir)).toBe([...owned.slice(0, status), ...state, ...owned.slice(status + 1)].join(eol));
    expect(parseAnnonce(dir)).toMatchObject({ status: "published", leboncoin_id: "1", photos: ["b.jpg", "a.jpg"], attributes: { Marque: "Btwin" } });

    updateAnnonce(dir, { status: "paused", paused_at: "2026-02-01" });
    updateAnnonce(dir, { status: "published", paused_at: undefined });
    expect(text(dir)).toBe([...owned.slice(0, status), ...state, ...owned.slice(status + 1)].join(eol));
  });

  it("adds a status the owner never wrote", () => {
    const dir = write(["---", "title: Vélo", "---", "Description."]);
    updateAnnonce(dir, { status: "deleted", deleted_at: "2026-01-01" });
    expect(text(dir)).toBe(["---", "title: Vélo", "status: deleted", 'deleted_at: "2026-01-01"', "---", "Description."].join("\n"));
  });
});

describe("scaffoldAnnonce", () => {
  it("creates the folder, photos/ dir and a draft stub", () => {
    const dir = join(scratch(), "new-one");
    const a = scaffoldAnnonce(dir, { title: "Vélo", category: "Vélos" });
    expect(existsSync(join(dir, ANNONCE_FILENAME))).toBe(true);
    expect(existsSync(join(dir, "photos"))).toBe(true);
    expect(a.status).toBe("draft");
    const parsed = parseAnnonce(dir);
    expect(parsed.title).toBe("Vélo");
    expect(parsed.category).toBe("Vélos");
    expect(parsed.description).toBe(PLACEHOLDER_BODY);
  });

  it("writes the optional full street address (new --address)", () => {
    const dir = join(scratch(), "addr");
    scaffoldAnnonce(dir, { title: "Vélo", address: "3 place d'Italie, 75013 Paris" });
    expect(readFileSync(join(dir, ANNONCE_FILENAME), "utf8")).toContain(`address: "3 place d'Italie, 75013 Paris"`);
    expect(parseAnnonce(dir).address).toBe("3 place d'Italie, 75013 Paris");
  });

  it("refuses to overwrite without force", () => {
    const dir = join(scratch(), "dupe");
    scaffoldAnnonce(dir);
    expect(() => scaffoldAnnonce(dir)).toThrow(/already exists/);
    expect(() => scaffoldAnnonce(dir, {}, { force: true })).not.toThrow();
  });
});

describe("photos", () => {
  it("listPhotoFiles returns only image files, sorted", () => {
    const dir = join(scratch(), "p");
    const pdir = join(dir, "photos");
    mkdirSync(pdir, { recursive: true });
    writeFileSync(join(pdir, "b.jpg"), "");
    writeFileSync(join(pdir, "a.png"), "");
    writeFileSync(join(pdir, "notes.txt"), "");
    expect(listPhotoFiles(dir)).toEqual(["a.png", "b.jpg"]);
  });

  it("resolvePhotoPaths honors the frontmatter order, else falls back to disk", () => {
    const dir = join(scratch(), "po");
    const pdir = join(dir, "photos");
    mkdirSync(pdir, { recursive: true });
    writeFileSync(join(pdir, "1.jpg"), "");
    writeFileSync(join(pdir, "2.jpg"), "");
    const ordered = resolvePhotoPaths(dir, { ...sample, photos: ["2.jpg", "1.jpg"] });
    expect(ordered.map((p) => p.split("/").pop())).toEqual(["2.jpg", "1.jpg"]);
    const fallback = resolvePhotoPaths(dir, { ...sample, photos: [] });
    expect(fallback.map((p) => p.split("/").pop())).toEqual(["1.jpg", "2.jpg"]);
  });
});

describe("listAnnonces", () => {
  it("returns annonces sorted by folder name and skips non-annonce dirs", () => {
    const root = scratch();
    scaffoldAnnonce(join(root, "b-ad"), { title: "Second" });
    scaffoldAnnonce(join(root, "a-ad"), { title: "First" });
    mkdirSync(join(root, "not-an-annonce"), { recursive: true });
    const all = listAnnonces(root);
    expect(all.map((a) => a.slug)).toEqual(["a-ad", "b-ad"]);
  });

  it("returns [] for a missing root", () => {
    expect(listAnnonces(join(tmpdir(), "does-not-exist-xyz"))).toEqual([]);
  });
});

describe("what the frontmatter cannot express is an error, never a value dropped", () => {
  const read = (lines: string[]) => {
    const dir = scratch();
    writeFileSync(join(dir, ANNONCE_FILENAME), `---\n${lines.join("\n")}\n---\nBody\n`);
    return parseAnnonce(dir);
  };

  it.each([
    [["photos: [public.jpg]"], ["public.jpg"]],
    [["photos: [a.jpg, 'b, c.jpg', \"d.jpg\"]  # two rooms"], ["a.jpg", "b, c.jpg", "d.jpg"]],
    [
      ["photos:", "- a.jpg", "- b.jpg"],
      ["a.jpg", "b.jpg"],
    ],
    [["photos:", "    - a.jpg"], ["a.jpg"]],
    [["photos: []"], []],
    [["photos:"], []],
    [["title: x"], []],
  ])("reads the photo selection %j", (lines, photos) => {
    expect(read(lines).photos).toEqual(photos);
  });

  it.each([
    [["photos: public.jpg"]],
    [["photos: [a.jpg"]],
    [["photos: [a.jpg, [b.jpg]]"]],
    [["photos: [", "  a.jpg", "]"]],
    [["photos: {a: b}"]],
    [["photos: *all"]],
    [["photos: |", "  a.jpg"]],
    [["photos:", "  a.jpg"]],
    [["photos:", "  - a.jpg", "  b.jpg"]],
    [["photos:", "  -a.jpg"]],
    [["photos:", '  - ""']],
    [["photos: [a.jpg]", "photos: []"]],
    [["  photos: [a.jpg]"]],
    [["photos : [a.jpg]"]],
  ])("refuses the photo selection %j instead of selecting every photo", (lines) => {
    expect(() => read(lines)).toThrow(/annonce\.md/);
  });

  it("refuses a known key written in another case instead of ignoring it", () => {
    expect(() => read(["Photos: [front.jpg]"])).toThrow(/`Photos`.*`photos`/);
    expect(() => read(["PRICE: 650"])).toThrow(/`price`/);
    expect(read(["title: x", "my_note: kept for me"]).title).toBe("x");
  });

  it("keeps a value that merely looks like a list or a number as it was written", () => {
    expect(read(['title: "[Vends] vélo"', "zipcode: 01000"])).toMatchObject({ title: "[Vends] vélo", zipcode: "01000" });
    expect(read(["title: [Vends] vélo"]).title).toBe("[Vends] vélo");
  });

  it("reads a whole price or refuses it, and refuses an unknown status", () => {
    expect(read(["price: 259 000 €"]).price).toBe(259000);
    expect(read(['price: "1.250,50"']).price).toBe(1250.5);
    expect(read(["price: 1.250"]).price).toBe(1250);
    expect(() => read(["price: 259k"])).toThrow(/price/);
    expect(() => read(["status: Published"])).toThrow(/status/);
  });
});
