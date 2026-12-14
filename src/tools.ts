import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CATEGORIES, type Entry, type Store } from "./data.js";
import { crText, monsterType, renderEntry, spellLevelSchool, summary } from "./render.js";

const CATEGORY_NAMES = Object.keys(CATEGORIES) as [string, ...string[]];
const SCHOOLS: Record<string, string> = {
  abjuration: "A", conjuration: "C", divination: "D", enchantment: "E", evocation: "V", illusion: "I", necromancy: "N", transmutation: "T",
};

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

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

export function buildServer(getStore: () => Store): McpServer {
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
      },
      annotations: { readOnlyHint: true },
    },
    async ({ name, category, source }) => {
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
      return text(note + renderEntry(store, picked) + footer);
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

  return server;
}
