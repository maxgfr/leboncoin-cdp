/**
 * The local annonce store: one folder per listing, markdown as the source of
 * truth.
 *
 *   annonces/<slug>/
 *     annonce.md        # YAML-subset frontmatter + body(=description)
 *     photos/           # *.jpg|*.jpeg|*.png|*.webp (upload source of truth)
 *     comparables.json  # written by `comparables` (raw Ad[])
 *     comparables.md    # human-readable digest for the agent
 *
 * Frontmatter is parsed/serialized by a tiny hand-rolled YAML subset (flat
 * scalars + one nested `attributes:` map + a `photos:` list) so the shipped
 * bundle stays zero-dependency — no `yaml` at runtime. What the subset does not
 * cover is an ERROR, never a value silently dropped: a photo selection read as
 * "no selection" would put every image of the folder online.
 */
import fs from "node:fs";
import path from "node:path";
import { parsePrice } from "./price";
import type { Annonce, AnnonceStatus } from "./types";

export const ANNONCE_FILENAME = "annonce.md";
export const PHOTOS_DIRNAME = "photos";
export const PLACEHOLDER_BODY = "<!-- Décris ton article ici (état, détails, raison de la vente…). L'IA améliorera ce texte. -->";

const PHOTO_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
export const STATUSES: AnnonceStatus[] = ["draft", "published", "deleted", "sold", "paused"];

/** Every key annonce.md can hold. */
const KEYS = [
  "title",
  "category",
  "price",
  "zipcode",
  "city",
  "address",
  "condition",
  "shipping",
  "attributes",
  "photos",
  "status",
  "leboncoin_id",
  "leboncoin_url",
  "published_at",
  "deleted_at",
  "sold_at",
  "paused_at",
  "renewed_at",
];

/* ───────────────────────────── parsing ───────────────────────────── */

function splitFrontmatter(raw: string): { fm: string; body: string } {
  const text = raw.replace(/\r\n/g, "\n");
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) {
    throw new Error("annonce.md is missing its `---` frontmatter block");
  }
  return { fm: m[1] ?? "", body: m[2] ?? "" };
}

function unquote(t: string): string {
  if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') {
    return t.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (t.length >= 2 && t[0] === "'" && t[t.length - 1] === "'") {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  return t;
}

/**
 * Drop a YAML-style inline comment: a `#` preceded by whitespace, outside quotes, ends the
 * value. Quoted scalar → cut after the closing quote; unquoted → cut at ` #`. A `#` inside
 * quotes or glued to the text (`C#`, `page#top`) is kept. A value that is only a comment → "".
 */
function stripComment(s: string): string {
  const t = s.trim();
  const q = t[0];
  if (q === '"' || q === "'") {
    for (let k = 1; k < t.length; k++) {
      if (q === '"' && t[k] === "\\") {
        k++;
        continue;
      }
      if (t[k] !== q) continue;
      if (q === "'" && t[k + 1] === "'") {
        k++;
        continue;
      }
      const after = t.slice(k + 1).trim();
      return after === "" || after.startsWith("#") ? t.slice(0, k + 1) : t;
    }
    return t; // unterminated quote: leave it as is
  }
  if (t.startsWith("#")) return "";
  const at = t.search(/\s#/);
  return at === -1 ? t : t.slice(0, at).trimEnd();
}

const isCommentLine = (l: string): boolean => l.trimStart().startsWith("#");

function parseScalar(s: string): string | number | boolean {
  const t = s.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  // Only when nothing is lost: "01000" (a zipcode) and "1.250" (a price) stay as written.
  if (/^-?\d+(\.\d+)?$/.test(t) && String(Number(t)) === t) return Number(t);
  return unquote(t);
}

/** An inline list, `[a.jpg, "b, c.jpg"]`. Null when it is not exactly that. */
function parseFlowList(s: string): string[] | null {
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const item = /\s*("(?:[^"\\]|\\["\\])*"|'(?:[^']|'')*'|[^\s"'[\]{},#&*!|>%@`][^"'[\]{},#]*)\s*(,|$)/y;
  const out: string[] = [];
  while (item.lastIndex < inner.length) {
    const m = item.exec(inner);
    if (!m) return null;
    out.push(unquote((m[1] as string).trim()));
    // A trailing comma is fine in YAML; an empty item is not.
    if (m[2] === "") break;
  }
  return out;
}

type FrontValue = string | number | boolean | string[] | Record<string, string>;

function parseFrontmatter(fm: string): Record<string, FrontValue> {
  const out: Record<string, FrontValue> = Object.create(null);
  const lines = fm.split("\n");
  const bad = (at: number, why: string): never => {
    throw new Error(`annonce.md: ${why} (frontmatter line ${at + 1}: "${(lines[at] ?? "").trim()}")`);
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim() || isCommentLine(line)) {
      i++;
      continue;
    }
    const m = line.match(/^([A-Za-z_][\w-]*):(.*)$/);
    if (!m) return bad(i, "unsupported syntax, expected `key: value`");
    const key = m[1] as string;
    // Ignored, « Photos: [front.jpg] » would put every image of the folder online.
    const known = KEYS.find((k) => k === key.toLowerCase());
    if (known && known !== key) bad(i, `\`${key}\` must be written \`${known}\``);
    if (key in out) bad(i, `\`${key}\` is set twice`);
    const rest = stripComment(m[2] ?? "");
    const at = i++; // the lines below belong to this key, if any

    if (rest !== "") {
      const list = key === "photos" || rest === "[]" ? parseFlowList(rest) : null;
      if (list) out[key] = list;
      else if (rest === "{}") out[key] = {};
      else if (/^[|>][-+\d]*$/.test(rest)) bad(at, `multi-line values are not supported (\`${key}\`)`);
      else out[key] = parseScalar(rest);
      continue;
    }

    // A nested block (map or list) may follow: indented lines, or `- item` lines at column 0 (comment lines skipped).
    const block: { text: string; at: number }[] = [];
    for (; i < lines.length; i++) {
      const l = lines[i] as string;
      if (!l.trim() || isCommentLine(l)) continue;
      if (!/^\s/.test(l) && !/^-(\s|$)/.test(l)) break;
      block.push({ text: l.trim(), at: i });
    }
    const first = block[0];
    if (!first) out[key] = "";
    else if (/^-(\s|$)/.test(first.text)) {
      out[key] = block.map((b) => {
        if (!/^-\s/.test(b.text)) bad(b.at, `expected \`- item\` in the \`${key}\` list`);
        return String(parseScalar(stripComment(b.text.slice(1))));
      });
    } else {
      const map: Record<string, string> = {};
      for (const b of block) {
        const bm = b.text.match(/^("(?:[^"\\]|\\.)*"|.+?):\s*(.*)$/);
        if (!bm) return bad(b.at, `expected \`name: value\` under \`${key}\``);
        map[unquote((bm[1] as string).trim())] = String(parseScalar(stripComment(bm[2] ?? "")));
      }
      out[key] = map;
    }
  }
  return out;
}

function str(v: FrontValue | undefined): string {
  return v == null || typeof v === "object" ? "" : String(v);
}
function optStr(v: FrontValue | undefined): string | undefined {
  const s = str(v);
  return s === "" ? undefined : s;
}
function normStatus(v: FrontValue | undefined): AnnonceStatus {
  if (v === undefined || v === "") return "draft";
  const s = str(v) as AnnonceStatus;
  // Read as "draft", a mistyped « Published » would let the same ad be published twice.
  if (!STATUSES.includes(s)) throw new Error(`annonce.md: unknown status "${str(v)}" (expected ${STATUSES.join(", ")})`);
  return s;
}
/** 0 = no price yet. One that cannot be read whole is refused: it would be rewritten, or published, as something else. */
function priceOf(v: FrontValue | undefined): number {
  const raw = str(v).trim();
  if (!raw && typeof v !== "object") return 0;
  const price = parsePrice(raw);
  if (price === null) throw new Error(`annonce.md: price "${raw}" is not an amount in euros (650, 259 000 €, 1.250,50)`);
  return price;
}
/** The photo selection. Anything but a list is refused: read as "none given", it would select every photo. */
function photoList(v: FrontValue | undefined): string[] {
  if (v === undefined || v === "") return [];
  if (!Array.isArray(v) || v.some((p) => !p.trim())) {
    throw new Error(
      "annonce.md: `photos` must be a list of file names: `photos: [front.jpg, back.jpg]`, or one `- front.jpg` per line (`[]` = every image in photos/)",
    );
  }
  return v;
}
function attributeMap(v: FrontValue | undefined): Record<string, string> {
  if (v === undefined || v === "") return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Error("annonce.md: `attributes` must hold one indented `name: value` per line");
  return v;
}

/** Parse `<dir>/annonce.md` into an Annonce (slug derived from the folder). */
export function parseAnnonce(dir: string): Annonce {
  const file = path.join(dir, ANNONCE_FILENAME);
  const raw = fs.readFileSync(file, "utf8");
  const { fm, body } = splitFrontmatter(raw);
  const f = parseFrontmatter(fm);
  return {
    slug: path.basename(path.resolve(dir)),
    title: str(f.title),
    category: str(f.category),
    price: priceOf(f.price),
    zipcode: str(f.zipcode),
    city: optStr(f.city),
    address: optStr(f.address),
    condition: optStr(f.condition),
    shipping: f.shipping === true ? true : f.shipping === false ? false : undefined,
    attributes: attributeMap(f.attributes),
    photos: photoList(f.photos),
    status: normStatus(f.status),
    leboncoin_id: optStr(f.leboncoin_id),
    leboncoin_url: optStr(f.leboncoin_url),
    published_at: optStr(f.published_at),
    deleted_at: optStr(f.deleted_at),
    sold_at: optStr(f.sold_at),
    paused_at: optStr(f.paused_at),
    renewed_at: optStr(f.renewed_at),
    description: body.trim(),
  };
}

/* ──────────────────────────── serializing ──────────────────────────── */

function q(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
function qKey(k: string): string {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : q(k);
}

/** Render an Annonce back to the canonical annonce.md text. */
export function serializeAnnonce(a: Annonce): string {
  const L: string[] = ["---"];
  L.push(`title: ${q(a.title)}`);
  L.push(`category: ${q(a.category)}`);
  L.push(`price: ${Number.isFinite(a.price) ? a.price : 0}`);
  L.push(`zipcode: ${q(a.zipcode)}`);
  if (a.city) L.push(`city: ${q(a.city)}`);
  if (a.address) L.push(`address: ${q(a.address)}`);
  if (a.condition) L.push(`condition: ${q(a.condition)}`);
  if (a.shipping !== undefined) L.push(`shipping: ${a.shipping}`);

  const attrKeys = Object.keys(a.attributes ?? {});
  if (attrKeys.length === 0) {
    L.push("attributes: {}");
  } else {
    L.push("attributes:");
    for (const k of attrKeys) L.push(`  ${qKey(k)}: ${q(String(a.attributes[k]))}`);
  }

  if (!a.photos || a.photos.length === 0) {
    L.push("photos: []");
  } else {
    L.push("photos:");
    for (const p of a.photos) L.push(`  - ${q(p)}`);
  }

  L.push(`status: ${a.status}`);
  if (a.leboncoin_id) L.push(`leboncoin_id: ${q(a.leboncoin_id)}`);
  if (a.leboncoin_url) L.push(`leboncoin_url: ${q(a.leboncoin_url)}`);
  if (a.published_at) L.push(`published_at: ${q(a.published_at)}`);
  if (a.deleted_at) L.push(`deleted_at: ${q(a.deleted_at)}`);
  if (a.sold_at) L.push(`sold_at: ${q(a.sold_at)}`);
  if (a.paused_at) L.push(`paused_at: ${q(a.paused_at)}`);
  if (a.renewed_at) L.push(`renewed_at: ${q(a.renewed_at)}`);
  L.push("---");
  L.push("");
  L.push(a.description.trim());
  L.push("");
  return L.join("\n");
}

/** Write the annonce back to `<dir>/annonce.md`. */
export function writeAnnonce(dir: string, a: Annonce): void {
  fs.writeFileSync(path.join(dir, ANNONCE_FILENAME), serializeAnnonce(a));
}

/** What a command writes back once Leboncoin did the action; every other key is the owner's. */
const STATE_KEYS = ["status", "leboncoin_id", "leboncoin_url", "published_at", "deleted_at", "sold_at", "paused_at", "renewed_at"] as const;
export type AnnonceState = Pick<Annonce, (typeof STATE_KEYS)[number]>;

/** `raw` with `changes` applied line by line: comments, unknown keys and layout are the owner's and stay as they are. */
function editState(raw: string, a: Annonce, changes: Partial<AnnonceState>): string {
  const { fm, body } = splitFrontmatter(raw);
  const lines = fm.split("\n");
  const lineOf = (key: string) => lines.findIndex((l) => l.startsWith(`${key}:`));
  for (const [n, key] of STATE_KEYS.entries()) {
    if (!(key in changes) || changes[key] === a[key]) continue;
    const value = changes[key];
    const at = lineOf(key);
    if (value === undefined) {
      if (at !== -1) lines.splice(at, 1);
      continue;
    }
    const line = `${key}: ${key === "status" ? value : q(value)}`;
    if (at !== -1) {
      const old = (lines[at] as string).slice(key.length + 1).trim();
      const comment = old.slice(stripComment(old).length).trim();
      lines[at] = comment ? `${line} ${comment}` : line;
      continue;
    }
    // After the closest state key before it, else last.
    const before = STATE_KEYS.slice(0, n)
      .map(lineOf)
      .filter((l) => l !== -1);
    lines.splice(before.length ? Math.max(...before) + 1 : lines.length, 0, line);
  }
  const text = `---\n${lines.join("\n")}\n---\n${body}`;
  return raw.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text;
}

/**
 * Set `changes` in `<dir>/annonce.md` as it is NOW: the owner may have edited it while a
 * command waited (a confirmation, up to 15 min for a submission). When it cannot be read
 * any more, the error says what to write: Leboncoin did the action already.
 */
export function updateAnnonce(dir: string, changes: Partial<AnnonceState>): void {
  const file = path.join(dir, ANNONCE_FILENAME);
  let text: string;
  try {
    text = editState(fs.readFileSync(file, "utf8"), parseAnnonce(dir), changes);
  } catch (e) {
    const lines = Object.entries(changes).filter(([, v]) => v !== undefined);
    throw new Error(
      `Leboncoin did it, but annonce.md could not be updated: ${(e as Error).message}. Repair it, then set ${lines.map(([k, v]) => `${k}: ${v}`).join(", ")}`,
    );
  }
  fs.writeFileSync(file, text);
}

/* ─────────────────────────── scaffold / list ─────────────────────────── */

export interface ScaffoldInit {
  title?: string;
  category?: string;
  price?: number;
  zipcode?: string;
  /** Full street address (private; the deposit form's « Adresse »). */
  address?: string;
  condition?: string;
  attributes?: Record<string, string>;
  /** Free-text description body (else the placeholder is written). */
  notes?: string;
}

/** Create `<dir>/annonce.md` + `<dir>/photos/` for a fresh draft listing. */
export function scaffoldAnnonce(dir: string, init: ScaffoldInit = {}, opts: { force?: boolean } = {}): Annonce {
  const file = path.join(dir, ANNONCE_FILENAME);
  if (fs.existsSync(file) && !opts.force) {
    throw new Error(`annonce already exists at ${file} (use --force to overwrite)`);
  }
  fs.mkdirSync(path.join(dir, PHOTOS_DIRNAME), { recursive: true });
  const a: Annonce = {
    slug: path.basename(path.resolve(dir)),
    title: init.title ?? "",
    category: init.category ?? "",
    price: init.price ?? 0,
    zipcode: init.zipcode ?? "",
    address: init.address,
    condition: init.condition,
    attributes: init.attributes ?? {},
    photos: [],
    status: "draft",
    description: init.notes && init.notes.trim() ? init.notes.trim() : PLACEHOLDER_BODY,
  };
  writeAnnonce(dir, a);
  return a;
}

/** List the photo filenames present in `<dir>/photos/` (sorted). */
export function listPhotoFiles(dir: string): string[] {
  const pdir = path.join(dir, PHOTOS_DIRNAME);
  if (!fs.existsSync(pdir)) return [];
  return fs
    .readdirSync(pdir)
    .filter((f) => PHOTO_EXTS.has(path.extname(f).toLowerCase()))
    .sort();
}

/**
 * Why `name` may not be uploaded, or null. A photo is an image file of the
 * listing's photos/ folder, and stays inside the listing folder once its symlinks
 * (and those of photos/ itself) are followed: anything else is somebody's private file.
 */
export function photoProblem(dir: string, name: string): string | null {
  if (!listPhotoFiles(dir).includes(name)) return `listed photo not found in photos/: ${name}`;
  try {
    const real = fs.realpathSync(path.join(dir, PHOTOS_DIRNAME, name));
    if (!real.startsWith(fs.realpathSync(dir) + path.sep)) return `photo is a link to a file outside the listing folder: ${name}`;
    if (!fs.statSync(real).isFile()) return `photo is not a file: ${name}`;
    fs.accessSync(real, fs.constants.R_OK);
    return null;
  } catch {
    return `photo cannot be read: ${name}`;
  }
}

/** Absolute paths to the photos to upload, in order (frontmatter list wins). Throws when one of them may not be. */
export function resolvePhotoPaths(dir: string, a: Annonce): string[] {
  const names = a.photos?.length ? a.photos : listPhotoFiles(dir);
  for (const n of names) {
    const problem = photoProblem(dir, n);
    if (problem) throw new Error(`annonce "${a.slug}": ${problem}`);
  }
  return names.map((n) => path.resolve(dir, PHOTOS_DIRNAME, n));
}

/** Parse every annonce under `root`. One that cannot be read is skipped, and said so on stderr. */
export function listAnnonces(root: string): Annonce[] {
  if (!fs.existsSync(root)) return [];
  const out: Annonce[] = [];
  for (const name of fs.readdirSync(root).sort()) {
    const dir = path.join(root, name);
    let isDir = false;
    try {
      isDir = fs.statSync(dir).isDirectory();
    } catch {
      isDir = false;
    }
    if (isDir && fs.existsSync(path.join(dir, ANNONCE_FILENAME))) {
      try {
        out.push(parseAnnonce(dir));
      } catch (e) {
        process.stderr.write(`leboncoin: skipped ${name}: ${(e as Error).message}\n`);
      }
    }
  }
  return out;
}
