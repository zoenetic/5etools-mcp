import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Raw } from "./data.js";
import { render, tags } from "./render.js";

export interface BookMeta {
  id: string;
  name: string;
  kind: "adventure" | "book" | "reference";
  group?: string;
  published?: string;
  contents: Raw[];
  load: () => Promise<Raw[]>;
}

export interface Passage {
  book: BookMeta;
  chapter: number;
  section: string;
  text: string;
}

async function readJson(file: string): Promise<Raw> {
  return JSON.parse(await readFile(file, "utf8"));
}

export class Books {
  byId = new Map<string, BookMeta>();
  private chapters = new Map<string, Promise<Raw[]>>();
  private index?: Promise<Passage[]>;

  list() {
    return [...this.byId.values()];
  }

  find(idOrName: string): BookMeta | undefined {
    const q = idOrName.toLowerCase().trim();
    const exact = this.byId.get(q) ?? this.list().find((b) => b.name.toLowerCase() === q);
    if (exact) return exact;
    const partial = this.list().filter((b) => b.name.toLowerCase().includes(q));
    return partial.length === 1 ? partial[0] : undefined;
  }

  candidates(idOrName: string) {
    const q = idOrName.toLowerCase().trim();
    return this.list().filter((b) => b.id.toLowerCase().includes(q) || b.name.toLowerCase().includes(q));
  }

  chaptersOf(book: BookMeta) {
    const key = book.id.toLowerCase();
    if (!this.chapters.has(key)) this.chapters.set(key, book.load());
    return this.chapters.get(key)!;
  }

  /** Every paragraph of every book, tagged with where it lives; built once, on first use. */
  passages() {
    this.index ??= (async () => {
      const out: Passage[] = [];
      for (const book of this.list()) {
        const chapters = await this.chaptersOf(book).catch(() => []);
        chapters.forEach((ch, i) => collect(ch, book, i, ch.name ?? "", out));
        this.chapters.delete(book.id.toLowerCase());
      }
      return out;
    })();
    return this.index;
  }
}

function collect(e: any, book: BookMeta, chapter: number, section: string, out: Passage[]) {
  if (e == null) return;
  if (typeof e === "string") {
    const text = tags(e).trim();
    if (text) out.push({ book, chapter, section, text });
    return;
  }
  if (Array.isArray(e)) return e.forEach((x) => collect(x, book, chapter, section, out));
  if (typeof e !== "object") return;
  const here = e.name && typeof e.name === "string" && (e.type === "section" || e.type === "entries" || e.type === "inset" || e.type === "insetReadaloud")
    ? tags(e.name)
    : section;
  if (e.type === "table") {
    for (const row of e.rows ?? []) {
      const cells = (row?.type === "row" ? row.row : row) ?? [];
      const text = cells.map((c: any) => render(c?.type === "cell" ? c.entry ?? "" : c)).join(" | ").trim();
      if (text) out.push({ book, chapter, section: here, text });
    }
    return;
  }
  for (const k of ["entries", "entry", "items", "headerEntries", "footerEntries"]) if (e[k]) collect(e[k], book, chapter, here, out);
}

export async function loadBooks(dataDir: string): Promise<Books> {
  const books = new Books();
  const add = (m: BookMeta) => books.byId.set(m.id.toLowerCase(), m);
  const fromFile = (file: string, prop: string, id: string) => async () => {
    const j = await readJson(path.join(dataDir, file));
    const list: Raw[] = j[prop] ?? [];
    return (list.find((x) => x.id === id) ?? list[0])?.data ?? [];
  };

  const [bookIdx, advIdx] = await Promise.all([
    readJson(path.join(dataDir, "books.json")).catch(() => ({}) as Raw),
    readJson(path.join(dataDir, "adventures.json")).catch(() => ({}) as Raw),
  ]);
  for (const b of bookIdx.book ?? [])
    add({ id: b.id, name: b.name, kind: "book", group: b.group, published: b.published, contents: b.contents ?? [],
      load: fromFile(`book/book-${b.id.toLowerCase()}.json`, "bookData", b.id) });
  for (const a of advIdx.adventure ?? [])
    add({ id: a.id, name: a.name, kind: "adventure", group: a.group, published: a.published, contents: a.contents ?? [],
      load: fromFile(`adventure/adventure-${a.id.toLowerCase()}.json`, "adventureData", a.id) });

  for (const [file, id, short] of [
    ["generated/bookref-quick.json", "bookref-quick", "quickref"],
    ["generated/bookref-dmscreen.json", "bookref-dmscreen", "dmscreen"],
  ]) {
    const j: Raw = await readJson(path.join(dataDir, file)).catch(() => ({}));
    const meta = j.reference?.[id];
    if (meta) add({ id: short, name: meta.name, kind: "reference", contents: meta.contents ?? [], load: async () => j.data?.[id] ?? [] });
  }
  return books;
}

// --- rendering ------------------------------------------------------------------

export function chapterLabel(meta: Raw | undefined, i: number) {
  const o = meta?.ordinal;
  const prefix = o ? `${o.type === "chapter" ? "Chapter" : o.type === "appendix" ? "Appendix" : o.type === "part" ? "Part" : o.type === "episode" ? "Episode" : "Level"} ${o.identifier}: ` : "";
  return `${prefix}${meta?.name ?? `Section ${i}`}`;
}

export function contentsMarkdown(book: BookMeta) {
  const lines = [`# ${book.name} (${book.id})`, ""];
  book.contents.forEach((c, i) => {
    lines.push(`[${i}] ${chapterLabel(c, i)}`);
    for (const h of c.headers ?? []) {
      const name = typeof h === "string" ? h : h.header;
      const depth = typeof h === "string" ? 0 : h.depth ?? 0;
      lines.push(`${"  ".repeat(depth + 1)}- ${tags(name)}`);
    }
  });
  return lines.join("\n");
}

const HEADED = new Set(["section", "entries"]);

/** Like `render`, but named sections become Markdown headings so a chapter keeps its outline. */
export function renderBookEntry(e: any, level = 2): string {
  if (e && typeof e === "object" && !Array.isArray(e) && HEADED.has(e.type) && e.name) {
    const body = (e.entries ?? []).map((x: any) => renderBookEntry(x, Math.min(level + 1, 6))).filter(Boolean).join("\n\n");
    return `${"#".repeat(level)} ${tags(e.name)}\n\n${body}`;
  }
  if (Array.isArray(e)) return e.map((x) => renderBookEntry(x, level)).filter(Boolean).join("\n\n");
  if (e && typeof e === "object" && HEADED.has(e.type) && !e.name)
    return (e.entries ?? []).map((x: any) => renderBookEntry(x, level)).filter(Boolean).join("\n\n");
  return render(e);
}

const norm = (s: string) => tags(s).toLowerCase().replace(/\s+/g, " ").trim();

/** Depth-first search for the named block inside a chapter. */
export function findSection(e: any, name: string): any {
  const q = norm(name);
  let partial: any;
  const walk = (x: any): any => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) {
      for (const y of x) {
        const r = walk(y);
        if (r) return r;
      }
      return;
    }
    if (typeof x.name === "string") {
      const n = norm(x.name);
      if (n === q) return x;
      if (!partial && n.includes(q)) partial = x;
    }
    for (const k of ["entries", "items"]) {
      const r = x[k] && walk(x[k]);
      if (r) return r;
    }
  };
  return walk(e) ?? partial;
}
