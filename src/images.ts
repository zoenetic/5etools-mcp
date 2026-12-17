import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Entry, Raw } from "./data.js";

export interface ImageRef {
  path: string;
  title?: string;
  kind: "token" | "art" | "map" | "image";
}

const EXT = /\.(webp|png|jpe?g|gif)$/i;
const MAX_DOWNLOAD = 40 << 20;

/** Paths inside the 5etools-img repo, e.g. `bestiary/tokens/MM/Aboleth.webp`. */
export function safeImagePath(p: string): string | undefined {
  const norm = path.posix.normalize(p.replace(/^\/+/, "").replace(/^img\//, ""));
  if (norm.startsWith("..") || norm.includes("\0") || !EXT.test(norm)) return undefined;
  return norm;
}

export class ImageCache {
  private pending = new Map<string, Promise<Buffer | undefined>>();
  private missing = new Set<string>();

  constructor(private dir: string, private base: string) {}

  fileFor(rel: string) {
    return path.join(this.dir, rel);
  }

  /** The original file, from disk or downloaded once; undefined if the repo has no such image. */
  get(p: string): Promise<Buffer | undefined> {
    const rel = safeImagePath(p);
    if (!rel || this.missing.has(rel)) return Promise.resolve(undefined);
    let job = this.pending.get(rel);
    if (!job) {
      job = this.load(rel).finally(() => this.pending.delete(rel));
      this.pending.set(rel, job);
    }
    return job;
  }

  private async load(rel: string) {
    const file = this.fileFor(rel);
    if (existsSync(file)) return readFile(file);
    const url = this.base + rel.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (res.status === 404) {
      this.missing.add(rel);
      return undefined;
    }
    if (!res.ok) throw new Error(`image fetch ${res.status} for ${rel}`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_DOWNLOAD) throw new Error(`image too large: ${rel}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, buf);
    await rename(tmp, file);
    return buf;
  }
}

export const SIZES = { small: 512, medium: 1024, large: 1568 } as const;

/** Shrunk to fit `max` pixels on the long side, re-encoded until it is under ~1 MB. */
export async function prepare(buf: Buffer, max: number) {
  const img = sharp(buf, { animated: false }).rotate().resize({ width: max, height: max, fit: "inside", withoutEnlargement: true });
  let out: Buffer = Buffer.alloc(0);
  for (const quality of [82, 65, 45]) {
    out = await img.clone().webp({ quality }).toBuffer();
    if (out.length < 1_000_000) break;
  }
  const meta = await sharp(out).metadata();
  return { data: out.toString("base64"), mimeType: "image/webp", width: meta.width, height: meta.height };
}

// --- which images belong to an entry -------------------------------------------------

const TOKEN_DIRS: Record<string, string> = { monster: "bestiary/tokens", object: "objects/tokens", vehicle: "vehicles/tokens" };

const toTokenName = (name: string) =>
  name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/Æ/g, "AE").replace(/æ/g, "ae").replace(/"/g, "");

export function tokenOf(e: Entry): ImageRef | undefined {
  const dir = TOKEN_DIRS[e.category];
  const d = e.data;
  if (!dir) return undefined;
  if (d.tokenHref?.type === "internal") return { path: d.tokenHref.path, kind: "token" };
  if (d.token) return { path: `${dir}/${d.token.source}/${toTokenName(d.token.name)}.webp`, kind: "token" };
  if (d.hasToken) return { path: `${dir}/${e.source}/${toTokenName(e.name)}.webp`, kind: "token" };
  return undefined;
}

/** Every internal image under an entry (`{type: "image", href: {type: "internal", path}}`). */
export function imagesIn(x: any, out: ImageRef[] = []): ImageRef[] {
  if (Array.isArray(x)) {
    for (const y of x) imagesIn(y, out);
  } else if (x && typeof x === "object") {
    if (x.type === "image" && x.href?.type === "internal" && typeof x.href.path === "string")
      out.push({ path: x.href.path, title: x.title, kind: x.imageType === "map" || x.imageType === "mapPlayer" ? "map" : "image" });
    for (const v of Object.values(x)) if (v && typeof v === "object") imagesIn(v, out);
  }
  return out;
}

/** Fluff files carry the art for each category, keyed like `monsterFluff`. */
const FLUFF_CATEGORY: Record<string, string> = {
  monsterFluff: "monster", classFluff: "class", subclassFluff: "subclass", backgroundFluff: "background",
  facilityFluff: "facility", conditionFluff: "condition", featFluff: "feat", itemFluff: "item", languageFluff: "language",
  objectFluff: "object", optionalfeatureFluff: "optionalfeature", raceFluff: "race", rewardFluff: "reward",
  trapFluff: "trap", hazardFluff: "trap", vehicleFluff: "vehicle", spellFluff: "spell",
};

const fluffKey = (category: string, name: string, source: string) => `${category}|${name}|${source}`.toLowerCase();

export class FluffImages {
  private map = new Map<string, ImageRef[]>();

  forEntry(e: Entry): ImageRef[] {
    return this.map.get(fluffKey(e.category, e.name, e.source)) ?? [];
  }

  static async load(dataDir: string): Promise<FluffImages> {
    const f = new FluffImages();
    const raw = new Map<string, Raw>();
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const ent of await readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) await walk(p);
        else if (/^fluff-.*\.json$/.test(ent.name) && !ent.name.includes("index")) files.push(p);
      }
    };
    await walk(dataDir);
    for (const file of files) {
      const json: Raw = JSON.parse(await readFile(file, "utf8"));
      for (const [prop, list] of Object.entries(json)) {
        const category = FLUFF_CATEGORY[prop];
        if (!category || !Array.isArray(list)) continue;
        for (const x of list) if (x?.name) raw.set(fluffKey(category, x.name, x.source ?? ""), { ...x, __category: category });
      }
    }
    const resolve = (x: Raw, depth = 0): ImageRef[] => {
      if (x.images) return imagesIn(x.images).map((i) => ({ ...i, kind: i.kind === "image" ? "art" : i.kind }));
      if (x._copy && depth < 5) {
        const base = raw.get(fluffKey(x.__category, x._copy.name, x._copy.source ?? x.source ?? ""));
        if (base) return resolve(base, depth + 1);
      }
      return [];
    };
    for (const [k, x] of raw) {
      const imgs = resolve(x);
      if (imgs.length) f.map.set(k, imgs);
    }
    return f;
  }
}

/** Token first, then art from fluff, then pictures inside the entry itself; de-duplicated. */
export function imagesOf(e: Entry, fluff: FluffImages): ImageRef[] {
  const all = [tokenOf(e), ...fluff.forEntry(e), ...imagesIn(e.data.fluff?.images ?? []), ...imagesIn(e.data.entries ?? [])]
    .filter((x): x is ImageRef => !!x);
  const seen = new Set<string>();
  return all.filter((i) => !seen.has(i.path) && seen.add(i.path));
}
