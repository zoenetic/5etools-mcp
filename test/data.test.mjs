import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { before, describe, test } from "node:test";
import { renderBookEntry } from "../dist/books.js";
import { loadStore } from "../dist/data.js";
import { imagesOf, prepare, safeImagePath } from "../dist/images.js";
import { renderEntry } from "../dist/render.js";
import sharp from "sharp";
import { page } from "../dist/tools.js";

const DATA_DIR = process.env.DATA_DIR ?? "5etools/data";
const skip = !existsSync(DATA_DIR) && `no 5etools data at ${DATA_DIR}; set DATA_DIR`;

function problems(s) {
  const out = [];
  if (s.includes("{@")) out.push(`unrendered tag: ${s.slice(s.indexOf("{@"), s.indexOf("{@") + 60)}`);
  if (s.includes("[object Object]")) out.push("[object Object]");
  const m = s.match(/.{0,40}\b(undefined|NaN)\b.{0,20}/);
  if (m) out.push(m[0]);
  return out;
}

describe("5etools data", { skip }, () => {
  let store;
  before(async () => {
    store = await loadStore(DATA_DIR);
  });

  test("every entry renders cleanly", () => {
    const bad = [];
    for (const [cat, list] of store.byCategory)
      for (const e of list) {
        let s;
        try {
          s = renderEntry(store, e);
        } catch (err) {
          bad.push(`${cat}:${e.name}|${e.source}: ${err.message}`);
          continue;
        }
        for (const p of problems(s)) bad.push(`${cat}:${e.name}|${e.source}: ${p}`);
      }
    assert.deepEqual(bad.slice(0, 20), []);
  });

  test("every copy is resolved", () => {
    const left = [...store.byCategory.values()].flat().filter((e) => e.data._copy).map((e) => `${e.category}:${e.name}|${e.source}`);
    assert.deepEqual(left.slice(0, 20), []);
  });

  test("lair actions and regional effects", () => {
    const s = renderEntry(store, store.get("monster", "Adult Red Dragon", "MM"));
    assert.match(s, /## Lair Actions/);
    assert.match(s, /## Regional Effects/);
  });

  test("root merge rules: setProp and addSkills", () => {
    assert.equal(store.get("monster", "Cat Skeleton", "CoS").data.vulnerable, undefined);
    assert.ok(store.get("monster", "Sylvira Savikas", "BGDIA").data.skill?.investigation);
  });

  test("every chapter of every book renders cleanly", async () => {
    const bad = [];
    for (const b of store.books.list()) {
      const chapters = await store.books.chaptersOf(b);
      if (chapters.length !== b.contents.length) bad.push(`${b.id}: ${chapters.length} chapters, ${b.contents.length} in contents`);
      chapters.forEach((ch, i) => {
        for (const p of problems(renderBookEntry(ch, 1))) bad.push(`${b.id}[${i}]: ${p}`);
      });
    }
    assert.deepEqual(bad.slice(0, 20), []);
  });

  test("entries list their token and art", () => {
    const paths = imagesOf(store.get("monster", "Aboleth", "MM"), store.fluffImages).map((i) => i.path);
    assert.deepEqual(paths.slice(0, 2), ["bestiary/tokens/MM/Aboleth.webp", "bestiary/MM/Aboleth.webp"]);
  });

  test("book search finds passages", async () => {
    const hits = (await store.books.passages()).filter((p) => p.book.id === "CoS" && p.text.includes("Ireena"));
    assert.ok(hits.length > 10);
  });
});

test("page cuts at a paragraph and resumes", () => {
  const full = Array.from({ length: 50 }, (_, i) => `para ${i} ${"x".repeat(40)}`).join("\n\n");
  const first = page(full, 0, 500);
  const next = Number(first.match(/offset=(\d+)/)[1]);
  assert.ok(next > 250 && next <= 500);
  assert.ok(full.slice(0, next).endsWith("x"));
  assert.equal(page(full, next, 10_000), full.slice(next));
});

test("image paths stay inside the image repo", () => {
  assert.equal(safeImagePath("img/bestiary/MM/Aboleth.webp"), "bestiary/MM/Aboleth.webp");
  assert.equal(safeImagePath("../../etc/passwd.png"), undefined);
  assert.equal(safeImagePath("bestiary/../../x.webp"), undefined);
  assert.equal(safeImagePath("bestiary/MM/Aboleth.json"), undefined);
});

test("prepare shrinks to the requested size", async () => {
  const big = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#808080" } }).png().toBuffer();
  const out = await prepare(big, 512);
  assert.equal(out.width, 512);
  assert.equal(out.height, 256);
});
