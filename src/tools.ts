import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CATEGORIES, type Entry, type Store } from "./data.js";
import { chapterLabel, contentsMarkdown, findSection, renderBookEntry, type BookMeta } from "./books.js";
import { imagesOf, prepare, SIZES, type ImageCache } from "./images.js";
import { crText, monsterType, renderEntry, spellLevelSchool, summary } from "./render.js";

const CATEGORY_NAMES = Object.keys(CATEGORIES) as [string, ...string[]];
const SCHOOLS: Record<string, string> = {
  abjuration: "A", conjuration: "C", divination: "D", enchantment: "E", evocation: "V", illusion: "I", necromancy: "N", transmutation: "T",
};

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

const PAGE_CHARS = Number(process.env.PAGE_CHARS ?? 30_000);

/** Long results are cut at a paragraph break, with the offset to continue from. */
export function page(full: string, offset = 0, max = PAGE_CHARS) {
  if (offset >= full.length) return `*(Nothing past offset ${offset}; the text is ${full.length} characters.)*`;
  const rest = full.slice(offset);
  if (rest.length <= max) return rest;
  const heading = rest.lastIndexOf("\n\n#", max);
  const para = rest.lastIndexOf("\n\n", max);
  const end = heading > max / 2 ? heading : para > max / 2 ? para : max;
  return `${rest.slice(0, end)}\n\n---\n*Continues: call again with offset=${offset + end} (${full.length} characters in all).*`;
}

const offsetArg = z.number().int().min(0).default(0).describe("Character offset to continue a long result from");

function score(name: string, q: string): number {
  const n = name.toLowerCase();
  if (n === q) return 100;
  if (n.startsWith(q)) return 80;
  if (n.includes(` ${q}`) || n.includes(`(${q}`)) return 60;
  if (n.includes(q)) return 40;
  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.length > 1 && tokens.every((t) => n.includes(t)) ? 20 : 0;
}

/** Newest printing first: entries that were not reprinted elsewhere win ties. */
const byPreference = (a: Entry, b: Entry) => Number(!!a.data.reprintedAs) - Number(!!b.data.reprintedAs);

const line = (store: Store, e: Entry, withCategory = true) => {
  const s = summary(store, e);
  return `- ${e.name} (${e.source})${withCategory ? ` [${e.category}]` : ""}${s ? ` — ${s}` : ""}`;
};

const sourceMatch = (e: Entry, source?: string) => !source || e.source.toLowerCase() === source.toLowerCase();

function parseCr(cr: any): number {
  const s = String(crText(cr));
  if (s.includes("/")) {
    const [a, b] = s.split("/").map(Number);
    return a / b;
  }
  return Number(s);
}

export function buildServer(getStore: () => Store, images: ImageCache): McpServer {
  const server = new McpServer({ name: "5etools", version: "1.0.0" });

  server.registerTool(
    "search",
    {
      title: "Search 5etools",
      description:
        "Search D&D 5e content by name across spells, monsters, items, classes, subclasses, class features, races/species, backgrounds, feats, conditions, rules and more. Returns names, sources and a one-line summary; use `get` for the full text.",
      inputSchema: {
        query: z.string().min(1).describe("Name or part of a name"),
        category: z.enum(CATEGORY_NAMES).optional().describe("Limit to one category"),
        source: z.string().optional().describe("Source abbreviation, e.g. PHB, XPHB, MM, XMM"),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, category, source, limit }) => {
      const store = getStore();
      const q = query.toLowerCase().trim();
      const hits: [number, Entry][] = [];
      for (const [cat, entries] of store.byCategory) {
        if (category && cat !== category) continue;
        for (const e of entries) {
          if (!sourceMatch(e, source)) continue;
          const s = score(e.name, q);
          if (s) hits.push([s, e]);
        }
      }
      hits.sort((a, b) => b[0] - a[0] || a[1].name.length - b[1].name.length || byPreference(a[1], b[1]) || a[1].name.localeCompare(b[1].name));
      if (!hits.length) return text(`No results for "${query}".`);
      const shown = hits.slice(0, limit).map(([, e]) => line(store, e));
      const more = hits.length > limit ? `\n…and ${hits.length - limit} more.` : "";
      return text(shown.join("\n") + more);
    },
  );

  server.registerTool(
    "get",
    {
      title: "Get 5etools entry",
      description:
        "Full rules text of one entry as Markdown: a spell, monster stat block, item, class (with all features), subclass, feat, race, condition, rule, etc. When several printings exist (e.g. PHB 2014 and XPHB 2024), the newest is returned unless `source` is given.",
      inputSchema: {
        name: z.string().min(1),
        category: z.enum(CATEGORY_NAMES).optional().describe("Category; searched across all if omitted"),
        source: z.string().optional().describe("Source abbreviation to pick a specific printing"),
        offset: offsetArg,
        include_image: z.boolean().default(false).describe("Also return the entry's first picture (token or art)"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ name, category, source, offset, include_image }) => {
      const store = getStore();
      const q = name.toLowerCase().trim();
      const cats = category ? [category] : [...store.byCategory.keys()];
      const all = cats.flatMap((c) => store.byCategory.get(c) ?? []);
      let matches = all.filter((e) => e.name.toLowerCase() === q);
      let note = "";
      if (!matches.length) {
        const best = all
          .map((e) => [score(e.name, q), e] as const)
          .filter(([s]) => s > 0)
          .sort((a, b) => b[0] - a[0] || a[1].name.length - b[1].name.length || byPreference(a[1], b[1]));
        if (!best.length) return text(`Nothing named "${name}"${category ? ` in ${category}` : ""}. Try \`search\`.`);
        matches = all.filter((e) => e.name === best[0][1].name && e.category === best[0][1].category);
        note = `*(No exact match for "${name}"; showing closest.)*\n\n`;
      }
      const picked = matches.filter((e) => sourceMatch(e, source)).sort(byPreference)[0];
      if (!picked) return text(`"${name}" exists in: ${matches.map((e) => `${e.source} [${e.category}]`).join(", ")}; not in ${source}.`);
      const others = matches.filter((e) => e !== picked);
      const footer = others.length ? `\n\n---\nOther versions: ${others.map((e) => `${e.source} [${e.category}]`).join(", ")}` : "";
      const pics = imagesOf(picked, store.fluffImages);
      const picList = pics.length
        ? `\n\n---\nImages (use \`get_image\`): ${pics.map((i) => `${i.kind}${i.title ? ` "${i.title}"` : ""} \`${i.path}\``).join("; ")}`
        : "";
      const result = text(page(note + renderEntry(store, picked) + footer + picList, offset));
      if (include_image && pics.length && offset === 0) {
        const img = await imageContent(pics[0].path, "medium");
        if (typeof img !== "string") return { content: [...result.content, img] };
      }
      return result;
    },
  );

  server.registerTool(
    "list_spells",
    {
      title: "List spells",
      description: "Filter spells by class, level, school, source, ritual or concentration.",
      inputSchema: {
        class: z.string().optional().describe("Class name, e.g. Wizard"),
        level: z.number().int().min(0).max(9).optional().describe("0 for cantrips"),
        school: z.string().optional().describe("e.g. evocation"),
        source: z.string().optional(),
        ritual: z.boolean().optional(),
        concentration: z.boolean().optional(),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      const store = getStore();
      const school = a.school ? SCHOOLS[a.school.toLowerCase()] ?? a.school.toUpperCase() : undefined;
      const list = (store.byCategory.get("spell") ?? []).filter((e) => {
        const d = e.data;
        if (a.level !== undefined && d.level !== a.level) return false;
        if (school && d.school !== school) return false;
        if (!sourceMatch(e, a.source)) return false;
        if (a.ritual !== undefined && !!d.meta?.ritual !== a.ritual) return false;
        if (a.concentration !== undefined && (d.duration ?? []).some((x: any) => x.concentration) !== a.concentration) return false;
        if (a.class) {
          const cls = store.spellClasses.get(`${e.name}|${e.source}`.toLowerCase()) ?? [];
          if (!cls.some((c) => c.toLowerCase() === a.class!.toLowerCase())) return false;
        }
        return true;
      });
      list.sort((x, y) => x.data.level - y.data.level || x.name.localeCompare(y.name) || byPreference(x, y));
      if (!list.length) return text("No spells match.");
      const out = list.slice(0, a.limit).map((e) => `- ${e.name} (${e.source}) — ${spellLevelSchool(e.data)}`);
      return text(`${list.length} spells${list.length > a.limit ? `, showing ${a.limit}` : ""}:\n${out.join("\n")}`);
    },
  );

  server.registerTool(
    "list_monsters",
    {
      title: "List monsters",
      description: "Filter monsters by challenge rating range, creature type, size, environment or source.",
      inputSchema: {
        cr_min: z.number().min(0).optional(),
        cr_max: z.number().min(0).optional(),
        type: z.string().optional().describe("e.g. dragon, undead, humanoid"),
        size: z.enum(["T", "S", "M", "L", "H", "G"]).optional(),
        environment: z.string().optional().describe("e.g. forest, underdark, coastal"),
        source: z.string().optional(),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      const store = getStore();
      const list = (store.byCategory.get("monster") ?? []).filter((e) => {
        const d = e.data;
        const cr = parseCr(d.cr);
        if (a.cr_min !== undefined && !(cr >= a.cr_min)) return false;
        if (a.cr_max !== undefined && !(cr <= a.cr_max)) return false;
        if (a.type && !monsterType(d).toLowerCase().includes(a.type.toLowerCase())) return false;
        if (a.size && !(d.size ?? []).includes(a.size)) return false;
        if (a.environment && !(d.environment ?? []).some((x: string) => x.toLowerCase().includes(a.environment!.toLowerCase()))) return false;
        return sourceMatch(e, a.source);
      });
      list.sort((x, y) => parseCr(x.data.cr) - parseCr(y.data.cr) || x.name.localeCompare(y.name));
      if (!list.length) return text("No monsters match.");
      const out = list.slice(0, a.limit).map((e) => `- ${e.name} (${e.source}) — CR ${crText(e.data.cr)} ${monsterType(e.data)}`);
      return text(`${list.length} monsters${list.length > a.limit ? `, showing ${a.limit}` : ""}:\n${out.join("\n")}`);
    },
  );

  server.registerTool(
    "list_sources",
    {
      title: "List sources",
      description: "Source abbreviations with full book names and how many entries each has, optionally for one category.",
      inputSchema: { category: z.enum(CATEGORY_NAMES).optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ category }) => {
      const store = getStore();
      const counts = new Map<string, number>();
      for (const [cat, entries] of store.byCategory) {
        if (category && cat !== category) continue;
        for (const e of entries) counts.set(e.source, (counts.get(e.source) ?? 0) + 1);
      }
      const rows = [...counts].sort((a, b) => b[1] - a[1]).map(([s, n]) => `- ${s}: ${store.sourceName(s)} (${n})`);
      return text(rows.join("\n"));
    },
  );

  const imageContent = async (p: string, size: keyof typeof SIZES) => {
    const buf = await images.get(p).catch((err) => {
      console.error(err);
      return undefined;
    });
    if (!buf) return `No image at \`${p}\`.`;
    const { data, mimeType } = await prepare(buf, SIZES[size]);
    return { type: "image" as const, data, mimeType };
  };

  server.registerTool(
    "get_image",
    {
      title: "Get image",
      description:
        "An image from 5etools: a monster token, creature or item art, a book illustration or a map. Paths come from `get` (its Images line) and `read_book` ([Image: …] and [Map: …] markers).",
      inputSchema: {
        path: z.string().min(1).describe("e.g. bestiary/tokens/MM/Aboleth.webp"),
        size: z.enum(["small", "medium", "large"]).default("medium").describe("Longest side: 512, 1024 or 1568 px"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ path, size }) => {
      const img = await imageContent(path, size);
      return typeof img === "string" ? text(img) : { content: [img] };
    },
  );

  const resolveBook = (store: Store, id: string): BookMeta | string => {
    const b = store.books.find(id);
    if (b) return b;
    const c = store.books.candidates(id);
    return c.length
      ? `"${id}" matches several: ${c.slice(0, 15).map((x) => `${x.id} (${x.name})`).join(", ")}`
      : `No book or adventure "${id}". Use \`list_books\`.`;
  };

  server.registerTool(
    "list_books",
    {
      title: "List books and adventures",
      description:
        "All sourcebooks and adventures, plus the Quick Reference (`quickref`) and DM Screen (`dmscreen`), with the IDs the other book tools take.",
      inputSchema: {
        kind: z.enum(["adventure", "book", "reference"]).optional(),
        query: z.string().optional().describe("Filter by name or ID"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ kind, query }) => {
      const q = query?.toLowerCase();
      const list = getStore().books.list()
        .filter((b) => (!kind || b.kind === kind) && (!q || b.id.toLowerCase().includes(q) || b.name.toLowerCase().includes(q)))
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
      if (!list.length) return text("No books match.");
      return text(list.map((b) => `- ${b.id}: ${b.name} [${b.kind}${b.published ? `, ${b.published.slice(0, 4)}` : ""}]`).join("\n"));
    },
  );

  server.registerTool(
    "book_contents",
    {
      title: "Book contents",
      description: "Chapters (numbered for `read_book`) and their section headings for one book or adventure.",
      inputSchema: { book: z.string().min(1).describe("ID or name, e.g. CoS, PHB, Curse of Strahd") },
      annotations: { readOnlyHint: true },
    },
    async ({ book }) => {
      const b = resolveBook(getStore(), book);
      return text(typeof b === "string" ? b : contentsMarkdown(b));
    },
  );

  server.registerTool(
    "read_book",
    {
      title: "Read book text",
      description:
        "The text of one chapter, or of one section within it, as Markdown. Long text is returned in parts; pass the `offset` it gives to continue.",
      inputSchema: {
        book: z.string().min(1).describe("ID or name"),
        chapter: z.union([z.number().int().min(0), z.string()]).optional().describe("The [index] from `book_contents` (not the printed chapter number), or a name such as \"Castle Ravenloft\" or \"Chapter 4\""),
        section: z.string().optional().describe("A heading to read just that part; without `chapter`, every chapter is searched for it"),
        offset: offsetArg,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ book, chapter, section, offset }) => {
      const store = getStore();
      const b = resolveBook(store, book);
      if (typeof b === "string") return text(b);
      const chapters = await store.books.chaptersOf(b);
      if (chapter === undefined) {
        if (!section) return text("Give a `chapter`, a `section`, or both. See `book_contents`.");
        for (const [n, ch] of chapters.entries()) {
          const found = findSection(ch.entries ?? ch, section);
          if (found) return text(page(`*${b.name} — ${chapterLabel(b.contents[n], n)}*\n\n${renderBookEntry(found, 2)}`, offset));
        }
        return text(`No section "${section}" in ${b.id}. See \`book_contents\`.`);
      }
      let i = typeof chapter === "number" ? chapter : Number.isInteger(Number(chapter)) ? Number(chapter) : -1;
      if (i < 0) {
        const q = String(chapter).toLowerCase();
        const labels = b.contents.map((c, n) => chapterLabel(c, n).toLowerCase());
        i = labels.findIndex((l) => l === q || l.startsWith(`${q}:`));
        if (i < 0) i = labels.findIndex((l) => l.includes(q));
      }
      const ch = chapters[i];
      if (!ch) return text(`No chapter "${chapter}" in ${b.id}; it has 0–${chapters.length - 1}. See \`book_contents\`.`);
      const title = `*${b.name} — ${chapterLabel(b.contents[i], i)}*\n\n`;
      if (!section) return text(page(title + renderBookEntry(ch, 1), offset));
      const found = findSection(ch.entries ?? ch, section);
      if (!found) return text(`No section "${section}" in chapter ${i} of ${b.id}. See \`book_contents\`.`);
      return text(page(title + renderBookEntry(found, 2), offset));
    },
  );

  server.registerTool(
    "search_books",
    {
      title: "Search book text",
      description:
        "Full-text search inside sourcebooks and adventures. Returns matching passages with the book, chapter and section to pass to `read_book`. The first search after a restart takes a few seconds.",
      inputSchema: {
        query: z.string().min(2).describe("Words to find; put a phrase in double quotes to match it exactly"),
        book: z.string().optional().describe("Limit to one book or adventure"),
        limit: z.number().int().min(1).max(50).default(10),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ query, book, limit }) => {
      const store = getStore();
      let only: BookMeta | undefined;
      if (book) {
        const b = resolveBook(store, book);
        if (typeof b === "string") return text(b);
        only = b;
      }
      const phrases = [...query.matchAll(/"([^"]+)"/g)].map((m) => m[1].toLowerCase());
      const words = query.replace(/"[^"]*"/g, " ").toLowerCase().split(/\s+/).filter((w) => w.length > 1);
      const plain = query.replace(/"/g, "").toLowerCase().trim();
      const hits: { score: number; p: Awaited<ReturnType<typeof store.books.passages>>[number] }[] = [];
      for (const p of await store.books.passages()) {
        if (only && p.book !== only) continue;
        const t = p.text.toLowerCase();
        if (!phrases.every((ph) => t.includes(ph)) || !words.every((w) => t.includes(w))) continue;
        hits.push({ score: (t.includes(plain) ? 2 : 0) + (p.section.toLowerCase().includes(plain) ? 1 : 0), p });
      }
      if (!hits.length) return text(`No passages match "${query}"${only ? ` in ${only.id}` : ""}.`);
      hits.sort((a, b) => b.score - a.score);
      const seen = new Set<string>();
      const out: string[] = [];
      for (const { p } of hits) {
        const key = `${p.book.id}|${p.chapter}|${p.section}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const t = p.text;
        const at = Math.max(0, t.toLowerCase().indexOf(phrases[0] ?? words[0] ?? plain) - 80);
        const snippet = `${at > 0 ? "…" : ""}${t.slice(at, at + 280)}${t.length > at + 280 ? "…" : ""}`;
        out.push(`- **${p.book.name}** (${p.book.id}) — [${p.chapter}] ${chapterLabel(p.book.contents[p.chapter], p.chapter)}${p.section ? ` › ${p.section}` : ""}\n  ${snippet.replace(/\n+/g, " ")}`);
        if (out.length >= limit) break;
      }
      return text(`${seen.size < hits.length ? `${hits.length} passages; ` : ""}showing ${out.length} sections:\n\n${out.join("\n")}`);
    },
  );

  return server;
}
