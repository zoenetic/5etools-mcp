import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type Raw = Record<string, any>;

export interface Entry {
  category: string;
  name: string;
  source: string;
  data: Raw;
}

/** Where each category lives in the 5etools `data/` folder. */
interface CategoryDef {
  /** Single JSON files, or a folder with an index.json mapping source -> file. */
  files?: string[];
  indexDir?: string;
  props: string[];
}

export const CATEGORIES: Record<string, CategoryDef> = {
  spell: { indexDir: "spells", props: ["spell"] },
  monster: { indexDir: "bestiary", props: ["monster"] },
  class: { indexDir: "class", props: ["class"] },
  subclass: { indexDir: "class", props: ["subclass"] },
  classfeature: { indexDir: "class", props: ["classFeature"] },
  subclassfeature: { indexDir: "class", props: ["subclassFeature"] },
  item: { files: ["items.json", "items-base.json", "magicvariants.json"], props: ["item", "baseitem", "magicvariant", "itemGroup"] },
  itemproperty: { files: ["items-base.json"], props: ["itemProperty", "itemMastery"] },
  race: { files: ["races.json"], props: ["race", "subrace"] },
  background: { files: ["backgrounds.json"], props: ["background"] },
  feat: { files: ["feats.json"], props: ["feat"] },
  optionalfeature: { files: ["optionalfeatures.json"], props: ["optionalfeature"] },
  condition: { files: ["conditionsdiseases.json"], props: ["condition", "disease", "status"] },
  action: { files: ["actions.json"], props: ["action"] },
  rule: { files: ["variantrules.json"], props: ["variantrule"] },
  skill: { files: ["skills.json", "senses.json"], props: ["skill", "sense"] },
  language: { files: ["languages.json"], props: ["language"] },
  deity: { files: ["deities.json"], props: ["deity"] },
  reward: { files: ["rewards.json"], props: ["reward"] },
  trap: { files: ["trapshazards.json"], props: ["trap", "hazard"] },
  object: { files: ["objects.json"], props: ["object"] },
  vehicle: { files: ["vehicles.json"], props: ["vehicle", "vehicleUpgrade"] },
  psionic: { files: ["psionics.json"], props: ["psionic"] },
  cult: { files: ["cultsboons.json"], props: ["cult", "boon"] },
  table: { files: ["tables.json"], props: ["table"] },
  facility: { files: ["bastions.json"], props: ["facility"] },
};

export const keyOf = (name: string, source: string) => `${name}|${source}`.toLowerCase();

/** Fields that tell entries of a category apart; class content is reprinted per class edition. */
const IDENTITY: Record<string, string[]> = {
  subclass: ["className", "classSource"],
  classfeature: ["className", "classSource", "level"],
  subclassfeature: ["className", "classSource", "subclassShortName", "subclassSource", "level"],
};

export const identity = (category: string, o: Raw) =>
  [keyOf(o.name, o.source ?? ""), ...(IDENTITY[category] ?? []).map((k) => String(o[k] ?? "").toLowerCase())].join("|");

export class Store {
  byCategory = new Map<string, Entry[]>();
  byKey = new Map<string, Map<string, Entry>>();
  sources = new Map<string, string>(); // id -> full name
  spellClasses = new Map<string, string[]>(); // spell key -> class names
  itemTypes = new Map<string, string>(); // abbreviation|source -> name
  loadedAt = new Date();

  constructor(public dataDir: string) {}

  get(category: string, name: string, source: string, extra: Raw = {}) {
    return this.byKey.get(category)?.get(identity(category, { ...extra, name, source }));
  }

  sourceName(id: string) {
    return this.sources.get(id.toLowerCase()) ?? id;
  }
}

async function readJson(file: string): Promise<Raw> {
  return JSON.parse(await readFile(file, "utf8"));
}

async function filesFor(dataDir: string, def: CategoryDef): Promise<string[]> {
  if (def.files) return def.files.map((f) => path.join(dataDir, f));
  const dir = path.join(dataDir, def.indexDir!);
  const index = await readJson(path.join(dir, "index.json"));
  return Object.values(index).map((f) => path.join(dir, f as string));
}

/** magicvariants keep the real fields under `inherits`; flatten them. */
function normalize(prop: string, raw: Raw): Raw {
  if (prop === "magicvariant" && raw.inherits) {
    const { inherits, ...rest } = raw;
    const { namePrefix, nameSuffix, ...inh } = inherits;
    return { ...inh, ...rest, source: inh.source ?? rest.source, _genericVariant: true };
  }
  return raw;
}

export async function loadStore(dataDir: string): Promise<Store> {
  const store = new Store(dataDir);
  const fileCache = new Map<string, Promise<Raw>>();
  const load = (f: string) => {
    if (!fileCache.has(f)) fileCache.set(f, readJson(f));
    return fileCache.get(f)!;
  };

  for (const [category, def] of Object.entries(CATEGORIES)) {
    const entries: Entry[] = [];
    for (const file of await filesFor(dataDir, def)) {
      if (!existsSync(file)) continue;
      const json = await load(file);
      for (const prop of def.props) {
        for (const raw of json[prop] ?? []) {
          if (!raw?.name) continue;
          const data = normalize(prop, raw);
          entries.push({ category, name: data.name, source: data.source ?? "", data: { ...data, __prop: prop } });
        }
      }
    }
    const map = new Map<string, Entry>();
    for (const e of entries) map.set(identity(category, e.data), e);
    store.byCategory.set(category, entries);
    store.byKey.set(category, map);
  }

  for (const [category, entries] of store.byCategory) resolveCopies(store, category, entries);

  for (const f of ["books.json", "adventures.json"]) {
    const j: Raw = await readJson(path.join(dataDir, f)).catch(() => ({}));
    for (const b of [...(j.book ?? []), ...(j.adventure ?? [])]) store.sources.set(String(b.id).toLowerCase(), b.name);
  }

  const lookup: Raw = await readJson(path.join(dataDir, "generated/gendata-spell-source-lookup.json")).catch(() => ({}));
  for (const [src, spells] of Object.entries<Raw>(lookup)) {
    for (const [name, info] of Object.entries<Raw>(spells)) {
      const classes = new Set<string>();
      for (const bySrc of Object.values<Raw>(info.class ?? {})) for (const c of Object.keys(bySrc)) classes.add(c);
      store.spellClasses.set(keyOf(name, src), [...classes].sort());
    }
  }

  for (const t of (await load(path.join(dataDir, "items-base.json"))).itemType ?? []) {
    store.itemTypes.set(`${t.abbreviation}|${t.source}`.toLowerCase(), t.name);
    store.itemTypes.set(String(t.abbreviation).toLowerCase(), t.name);
  }

  store.loadedAt = new Date();
  return store;
}

// --- _copy resolution -------------------------------------------------------

const NOT_COPIED = new Set([
  "page", "srd", "srd52", "basicRules", "basicRules2024", "otherSources", "reprintedAs", "referenceSources",
  "hasFluff", "hasFluffImages", "hasToken", "altArt", "isReprinted", "_versions", "soundClip", "tokenUrl",
]);

function resolveCopies(store: Store, category: string, entries: Entry[]) {
  const resolving = new Set<Entry>();
  const resolve = (e: Entry): Raw => {
    const copy = e.data._copy;
    if (!copy) return e.data;
    if (resolving.has(e)) return e.data;
    resolving.add(e);
    const base = store.get(category, copy.name, copy.source ?? e.source, copy);
    if (!base) return e.data;
    const baseData = structuredClone(resolve(base));
    for (const k of Object.keys(baseData)) if (NOT_COPIED.has(k) && !copy._preserve?.[k]) delete baseData[k];
    const { _copy, ...own } = e.data;
    const merged = { ...baseData, ...own };
    applyMods(merged, copy._mod ?? {});
    e.data = merged;
    resolving.delete(e);
    return merged;
  };
  for (const e of entries) resolve(e);
}

const nameOf = (x: any) => (typeof x === "string" ? x : x?.name);

function applyMods(obj: Raw, mods: Raw) {
  for (const [prop, modOrList] of Object.entries(mods)) {
    for (const mod of Array.isArray(modOrList) ? modOrList : [modOrList]) {
      if (prop === "*") {
        for (const k of Object.keys(obj)) if (!k.startsWith("_")) applyMod(obj, k, mod);
      } else if (prop !== "_") applyMod(obj, prop, mod);
    }
  }
}

function applyMod(obj: Raw, prop: string, mod: any) {
  if (mod === "remove") return void delete obj[prop];
  if (!mod?.mode) return;
  const items = mod.items === undefined ? [] : Array.isArray(mod.items) ? mod.items : [mod.items];
  const arr: any[] = Array.isArray(obj[prop]) ? obj[prop] : [];
  const findIdx = (target: any) =>
    typeof target === "object" && target?.index !== undefined
      ? target.index
      : arr.findIndex((x) => nameOf(x) === (typeof target === "object" ? target.name ?? target.regex : target));
  switch (mod.mode) {
    case "appendArr":
      obj[prop] = [...arr, ...items];
      break;
    case "prependArr":
      obj[prop] = [...items, ...arr];
      break;
    case "insertArr":
      arr.splice(mod.index ?? arr.length, 0, ...items);
      obj[prop] = arr;
      break;
    case "appendIfNotExistsArr":
      obj[prop] = [...arr, ...items.filter((i: any) => !arr.some((a) => JSON.stringify(a) === JSON.stringify(i)))];
      break;
    case "replaceArr":
    case "replaceOrAppendArr": {
      const i = findIdx(mod.replace);
      if (i >= 0) arr.splice(i, 1, ...items);
      else if (mod.mode === "replaceOrAppendArr") arr.push(...items);
      obj[prop] = arr;
      break;
    }
    case "removeArr": {
      const names = mod.names === undefined ? [] : Array.isArray(mod.names) ? mod.names : [mod.names];
      obj[prop] = arr.filter(
        (x) => !names.includes(nameOf(x)) && !items.some((i: any) => JSON.stringify(i) === JSON.stringify(x)),
      );
      break;
    }
    case "replaceTxt": {
      if (obj[prop] === undefined) break;
      const re = new RegExp(mod.replace, mod.flags ?? "g");
      const walk = (v: any): any =>
        typeof v === "string" ? v.replace(re, mod.with) : Array.isArray(v) ? v.map(walk) : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "name" || k === "type" ? x : walk(x)]))
          : v;
      obj[prop] = walk(obj[prop]);
      break;
    }
    // Other modes (scalarAddProp, addSpells, ...) are rare; the base entry is used unchanged.
  }
}

// --- repository management ---------------------------------------------------

export async function ensureRepo(repoDir: string, repoUrl: string, branch: string) {
  if (existsSync(path.join(repoDir, ".git"))) return;
  console.log(`cloning ${repoUrl} (${branch}) into ${repoDir}…`);
  await exec("git", ["clone", "--depth", "1", "--branch", branch, repoUrl, repoDir], { maxBuffer: 1 << 26 });
}

/** Returns true when the checkout changed. */
export async function updateRepo(repoDir: string, branch: string) {
  const head = async () => (await exec("git", ["-C", repoDir, "rev-parse", "HEAD"])).stdout.trim();
  const before = await head();
  await exec("git", ["-C", repoDir, "fetch", "--depth", "1", "origin", branch], { maxBuffer: 1 << 26 });
  await exec("git", ["-C", repoDir, "reset", "--hard", "FETCH_HEAD"]);
  return (await head()) !== before;
}
