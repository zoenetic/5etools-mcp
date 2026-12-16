import { keyOf, proficiencyBonus, type Entry, type Raw, type Store } from "./data.js";

// --- {@tag ...} markup --------------------------------------------------------

const ATK: Record<string, string> = {
  mw: "Melee Weapon Attack:", rw: "Ranged Weapon Attack:", ms: "Melee Spell Attack:", rs: "Ranged Spell Attack:",
  "mw,rw": "Melee or Ranged Weapon Attack:", "ms,rs": "Melee or Ranged Spell Attack:",
  m: "Melee Attack Roll:", r: "Ranged Attack Roll:", "m,r": "Melee or Ranged Attack Roll:",
};
const ABIL: Record<string, string> = {
  str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma",
};
/** Tags whose display text is not in the usual third slot (name|source|display). */
const DISPLAY_AT: Record<string, number> = {
  deity: 3, card: 3, classFeature: 5, subclassFeature: 7,
  "5etools": 0, filter: 0, book: 0, adventure: 0, quickref: 0, area: 0, footnote: 0, tip: 0, color: 0,
  highlight: 0, help: 0, style: 0, font: 0, homebrew: 0, loader: 0,
};

const signed = (n: string) => (/^-/.test(n) ? n : `+${n}`);

function tag(name: string, text: string): string {
  const p = text.split("|");
  switch (name) {
    case "b": case "bold": return `**${text}**`;
    case "i": case "italic": return `*${text}*`;
    case "s": case "strike": return `~~${text}~~`;
    case "code": return `\`${text}\``;
    case "h": return "*Hit:* ";
    case "m": return "*Miss:* ";
    case "hom": return "*Hit or Miss:* ";
    case "atk": case "atkr": return `*${ATK[text] ?? "Attack:"}*`;
    case "hit": return signed(p[0]);
    case "d20": return p[1] ?? signed(p[0]);
    case "dc": return `DC ${p[1] ?? p[0]}`;
    case "damage": case "dice": case "autodice": return p[1] ?? p[0];
    case "scaledamage": case "scaledice": return p[4] ?? p[2];
    case "recharge": return !text || text === "6" ? "(Recharge 6)" : `(Recharge ${text}–6)`;
    case "chance": return p[1] ?? `${p[0]} percent`;
    case "actSave": return `*${ABIL[text] ?? text} Saving Throw:*`;
    case "actSaveFail": return text ? `*Failure by ${text} or More:*` : "*Failure:*";
    case "actSaveSuccess": return "*Success:*";
    case "actSaveSuccessOrFail": return "*Failure or Success:*";
    case "actTrigger": return "*Trigger:*";
    case "actResponse": return text === "d" ? "*Response—*" : "*Response:*";
    case "hitYourSpellAttack": return p[0] || "your spell attack modifier";
    case "ability": return `${p[1] ?? ""}`.trim() || p[0];
    case "coinflip": return p[0] || "flip a coin";
    case "link": return p[1] ? `[${p[0]}](${p[1]})` : p[0];
  }
  const at = DISPLAY_AT[name] ?? 2;
  return p[at] || p[0];
}

export function tags(s: string): string {
  let prev: string;
  do {
    prev = s;
    s = s.replace(/\{@(\w+)(?: ([^{}]*))?\}/g, (_m, t: string, text = "") => tag(t, text.trim()));
  } while (s !== prev);
  return s;
}

// --- entries -----------------------------------------------------------------

const cellText = (c: any): string =>
  render(c?.type === "cell" ? c.entry ?? (c.roll ? rollText(c.roll) : "") : c)
    .replace(/\n+/g, " ")
    .replace(/\|/g, "\\|");

const rollText = (r: Raw) => (r.exact !== undefined ? `${r.exact}` : `${r.min}–${r.max}`);

const quote = (s: string) => s.split("\n").map((l) => `> ${l}`).join("\n");

function named(name: string | undefined, body: string) {
  if (!name) return body;
  return body.includes("\n") || !body ? `**${tags(name)}.**\n${body}` : `**${tags(name)}.** ${body}`;
}

export function render(e: any): string {
  if (e == null) return "";
  if (typeof e === "string") return tags(e);
  if (typeof e === "number") return String(e);
  if (Array.isArray(e)) return e.map(render).filter(Boolean).join("\n\n");

  switch (e.type) {
    case "list":
      return (e.items ?? []).map((i: any) => `- ${render(i).replace(/\n/g, "\n  ")}`).join("\n");
    case "item": case "itemSub": case "itemSpell":
      return named(e.name, render(e.entry ?? e.entries));
    case "inset": case "insetReadaloud": case "variant": case "variantSub":
      return quote(named(e.name, render(e.entries)));
    case "quote":
      return quote(render(e.entries) + (e.by ? `\n— ${tags(e.by)}${e.from ? `, *${tags(e.from)}*` : ""}` : ""));
    case "table":
      return table(e);
    case "tableGroup":
      return render(e.tables);
    case "inline": case "inlineBlock":
      return (e.entries ?? []).map(render).join("");
    case "abilityDc":
      return `**${e.name} save DC** = 8 + your proficiency bonus + your ${abilList(e.attributes)} modifier`;
    case "abilityAttackMod":
      return `**${e.name} attack modifier** = your proficiency bonus + your ${abilList(e.attributes)} modifier`;
    case "abilityGeneric":
      return `${e.name ? `**${e.name}** = ` : ""}${tags(e.text ?? e.entry ?? "")}${e.attributes ? ` ${abilList(e.attributes)}` : ""}`;
    case "refClassFeature": return `- ${e.classFeature.split("|")[0]}`;
    case "refSubclassFeature": return `- ${e.subclassFeature.split("|")[0]}`;
    case "refOptionalfeature": return `- ${e.optionalfeature.split("|")[0]}`;
    case "statblock": case "statblockInline": return `*(See ${e.name ?? e.data?.name ?? "statblock"}.)*`;
    case "spellcasting": return spellcasting(e);
    case "hr": return "---";
    case "image": {
      const where = e.href?.type === "internal" ? `\`${e.href.path}\`` : e.href?.url ?? "";
      const label = e.imageType === "map" || e.imageType === "mapPlayer" ? "Map" : "Image";
      return where ? `*[${label}${e.title ? `: ${tags(e.title)}` : ""} — ${where}]*` : "";
    }
    case "gallery": return (e.images ?? []).map(render).filter(Boolean).join("\n");
    case "flowchart": return "";
    case "link": return tags(e.text ?? e.entry ?? "");
    case "dice": return (e.toRoll ?? []).map((d: Raw) => `${d.number}d${d.faces}${d.modifier ? signed(String(d.modifier)) : ""}`).join(" + ");
    case "bonus": return signed(String(e.value));
    case "bonusSpeed": return `${signed(String(e.value))} ft.`;
  }
  // entries, section, options, flowBlock, homebrew, and anything unknown
  const body = render(e.entries ?? e.entry ?? e.items ?? "");
  return e.name ? named(e.name, body) : body;
}

const abilList = (a: string[] = []) => a.map((x) => ABIL[x] ?? x).join(" or ");

function table(t: Raw): string {
  const rows: any[][] = (t.rows ?? []).map((r: any) => (r?.type === "row" ? r.row : r));
  const width = Math.max(t.colLabels?.length ?? 0, ...rows.map((r) => r.length));
  if (!width) return "";
  const head = (t.colLabels ?? Array(width).fill("")).map(cellText);
  const out = [`| ${head.join(" | ")} |`, `|${" --- |".repeat(width)}`];
  for (const r of rows) out.push(`| ${r.map(cellText).join(" | ")} |`);
  if (t.caption) out.unshift(`**${tags(t.caption)}**`);
  if (t.footnotes) out.push("", render(t.footnotes));
  return out.join("\n");
}

function spellList(ss: any[]) {
  return ss.map((s) => (typeof s === "string" ? tags(s) : tags(s.entry ?? ""))).join(", ");
}

function spellcasting(sc: Raw): string {
  const out: string[] = [];
  if (sc.headerEntries) out.push(render(sc.headerEntries));
  if (sc.will?.length) out.push(`At will: ${spellList(sc.will)}`);
  for (const k of ["daily", "rest", "restLong", "weekly", "monthly", "yearly"]) {
    const per = { daily: "day", rest: "rest", restLong: "long rest", weekly: "week", monthly: "month", yearly: "year" }[k];
    for (const [n, list] of Object.entries<any>(sc[k] ?? {}))
      if (list.length) out.push(`${n.replace("e", "")}/${per}${n.endsWith("e") ? " each" : ""}: ${spellList(list)}`);
  }
  for (const [lvl, v] of Object.entries<any>(sc.spells ?? {})) {
    const label = lvl === "0" ? "Cantrips (at will)" : `${ordinal(+lvl)} level${v.slots ? ` (${v.slots} slots)` : ""}`;
    if (v.spells?.length) out.push(`${label}: ${spellList(v.spells)}`);
  }
  if (sc.footerEntries) out.push(render(sc.footerEntries));
  return named(sc.name, out.join("\n"));
}

// --- helpers -------------------------------------------------------------------

export const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const SIZE: Record<string, string> = { F: "Fine", D: "Diminutive", T: "Tiny", S: "Small", M: "Medium", L: "Large", H: "Huge", G: "Gargantuan", C: "Colossal", V: "Varies" };
const SCHOOL: Record<string, string> = { A: "abjuration", C: "conjuration", D: "divination", E: "enchantment", V: "evocation", I: "illusion", N: "necromancy", T: "transmutation", P: "psionic" };
const ALIGN: Record<string, string> = { L: "lawful", N: "neutral", NX: "neutral", NY: "neutral", C: "chaotic", G: "good", E: "evil", U: "unaligned", A: "any alignment" };

export function sourceLine(store: Store, d: Raw) {
  const src = d.source ? store.sourceName(d.source) : "";
  return `*${src}${d.page ? `, p. ${d.page}` : ""}*`;
}

function joinParts(...parts: (string | number | false | undefined | null)[]) {
  return parts.filter(Boolean).join("\n\n");
}

// --- spells --------------------------------------------------------------------

export function spellLevelSchool(d: Raw) {
  const school = SCHOOL[d.school] ?? d.school;
  const base = d.level === 0 ? `${cap(school)} cantrip` : `${ordinal(d.level)}-level ${school}`;
  return d.meta?.ritual ? `${base} (ritual)` : base;
}

function spellTime(t: Raw[] = []) {
  return t.map((x) => `${x.number} ${x.unit === "bonus" ? "bonus action" : x.unit}${x.number > 1 ? "s" : ""}${x.condition ? `, ${tags(x.condition)}` : ""}`).join(" or ");
}

function spellRange(r: Raw = {}) {
  const dist = r.distance ?? {};
  const d = dist.amount !== undefined ? `${dist.amount} ${dist.type}` : dist.type;
  switch (r.type) {
    case "point": return d === "self" ? "Self" : d === "touch" ? "Touch" : cap(String(d ?? ""));
    case "special": return "Special";
    default: return `Self (${dist.amount}-${String(dist.type).replace(/s$/, "")} ${r.type})`;
  }
}

function spellComponents(c: Raw = {}) {
  const out = [c.v && "V", c.s && "S", c.r && "R"].filter(Boolean) as string[];
  if (c.m) out.push(`M (${typeof c.m === "string" ? c.m : c.m.text})`);
  return out.join(", ");
}

function spellDuration(ds: Raw[] = []) {
  return ds.map((d) => {
    if (d.type === "instant") return "Instantaneous";
    if (d.type === "permanent") return `Until ${(d.ends ?? ["dispel"]).map((e: string) => (e === "dispel" ? "dispelled" : e === "trigger" ? "triggered" : e)).join(" or ")}`;
    if (d.type === "special") return "Special";
    const n = d.duration?.amount ?? 1;
    const u = `${n} ${d.duration?.type}${n > 1 ? "s" : ""}`;
    return d.concentration ? `Concentration, up to ${u}` : u;
  }).join(" or ");
}

function spell(store: Store, d: Raw) {
  const classes = store.spellClasses.get(`${d.name}|${d.source}`.toLowerCase());
  return joinParts(
    `# ${d.name}`,
    `${sourceLine(store, d)}\n*${spellLevelSchool(d)}*`,
    [
      `**Casting Time:** ${spellTime(d.time)}`,
      `**Range:** ${spellRange(d.range)}`,
      `**Components:** ${spellComponents(d.components)}`,
      `**Duration:** ${spellDuration(d.duration)}`,
      classes?.length ? `**Classes:** ${classes.join(", ")}` : "",
    ].filter(Boolean).join("  \n"),
    render(d.entries),
    render(d.entriesHigherLevel),
  );
}

// --- monsters ------------------------------------------------------------------

export function crText(cr: any) {
  return typeof cr === "object" && cr ? cr.cr : cr ?? "—";
}

function creatureType(t: any): string {
  if (!t) return "";
  if (typeof t === "string") return t;
  let base = typeof t.type === "string" ? t.type : (t.type?.choose ?? []).join(" or ");
  if (t.swarmSize) base = `swarm of ${SIZE[t.swarmSize]} ${base}s`;
  const tg = (t.tags ?? []).map((x: any) => (typeof x === "string" ? x : `${x.prefix} ${x.tag}`));
  return tg.length ? `${base} (${tg.join(", ")})` : base;
}

export function monsterType(d: Raw) {
  return `${(d.size ?? []).map((s: string) => SIZE[s]).join(" or ")} ${creatureType(d.type)}`.trim();
}

function alignment(a: any[] = []): string {
  if (!a.length) return "";
  if (typeof a[0] === "object") return a.map((x) => x.special ?? alignment(x.alignment) + (x.chance ? ` (${x.chance}%)` : "")).join(" or ");
  const s = a.map((x) => ALIGN[x] ?? x);
  if (a.length === 5 && !a.includes("G")) return "any non-good alignment";
  if (a.length === 5 && !a.includes("E")) return "any non-evil alignment";
  if (a.length === 5 && !a.includes("L")) return "any non-lawful alignment";
  if (a.length === 5 && !a.includes("C")) return "any non-chaotic alignment";
  return s.join(" ");
}

function ac(a: any[] = []) {
  return a.map((x) => (typeof x === "number" ? `${x}` : x.special ?? `${x.ac}${x.from ? ` (${x.from.map(tags).join(", ")})` : ""}${x.condition ? ` ${tags(x.condition)}` : ""}`)).join(", ");
}

function speed(s: Raw = {}) {
  return Object.entries(s)
    .filter(([k]) => k !== "canHover" && k !== "choose" && k !== "alternate")
    .map(([k, v]) => {
      const val = typeof v === "object" ? `${v.number} ft.${v.condition ? ` ${tags(v.condition)}` : ""}` : v === true ? "equal to walking speed" : `${v} ft.`;
      return k === "walk" ? val : `${k} ${val}${k === "fly" && s.canHover ? " (hover)" : ""}`;
    })
    .join(", ");
}

function dmgList(xs: any[] | undefined, key: string): string {
  if (!xs) return "";
  return xs.map((x) => (typeof x === "string" ? x : x.special ?? `${x.preNote ? `${x.preNote} ` : ""}${dmgList(x[key], key)}${x.note ? ` ${x.note}` : ""}`)).join("; ");
}

/** 2024 stat blocks: a number is the bonus; an object adds proficiency (x2 for expertise) to Dex. */
function initiative(d: Raw) {
  const i = d.initiative;
  if (typeof i === "number") return signed(String(i));
  const pb = proficiencyBonus(d.cr);
  const total = Math.floor(((typeof d.dex === "number" ? d.dex : 10) - 10) / 2) + (i?.proficiency ?? 0) * pb;
  return `${signed(String(total))} (${10 + total})`;
}

const mod = (n: number) => { const m = Math.floor((n - 10) / 2); return m >= 0 ? `+${m}` : `${m}`; };

function section(title: string, items: any[] | undefined, header?: any) {
  if (!items?.length && !header) return "";
  return `## ${title}\n\n${joinParts(header && render(header), ...(items ?? []).map(render))}`;
}

function monster(store: Store, d: Raw) {
  const kv = (o: Raw | undefined): string =>
    o ? Object.entries(o).filter(([k]) => !k.startsWith("_")).map(([k, v]) =>
      k === "other" && Array.isArray(v) ? v.map((x) => (x.oneOf ? `one of: ${kv(x.oneOf)}` : kv(x))).join("; ") : `${cap(k)} ${v}`,
    ).join(", ") : "";
  const crRaw = d.cr;
  const lines = [
    d.ac && `**Armor Class** ${ac(d.ac)}`,
    d.hp && `**Hit Points** ${d.hp.special ?? `${d.hp.average} (${d.hp.formula})`}`,
    d.speed && `**Speed** ${speed(d.speed)}`,
    d.initiative !== undefined && `**Initiative** ${initiative(d)}`,
  ];
  const abil = ["str", "dex", "con", "int", "wis", "cha"];
  const table = d.str === undefined ? "" : `| ${abil.map((a) => a.toUpperCase()).join(" | ")} |\n|${" :-: |".repeat(6)}\n| ${abil.map((a) => (typeof d[a] === "number" ? `${d[a]} (${mod(d[a])})` : d[a]?.special ?? "—")).join(" | ")} |`;
  const details = [
    d.save && `**Saving Throws** ${kv(d.save)}`,
    d.skill && `**Skills** ${kv(d.skill)}`,
    d.vulnerable && `**Damage Vulnerabilities** ${dmgList(d.vulnerable, "vulnerable")}`,
    d.resist && `**Damage Resistances** ${dmgList(d.resist, "resist")}`,
    d.immune && `**Damage Immunities** ${dmgList(d.immune, "immune")}`,
    d.conditionImmune && `**Condition Immunities** ${dmgList(d.conditionImmune, "conditionImmune")}`,
    d.gear && `**Gear** ${d.gear.map((g: any) => (typeof g === "string" ? g.split("|")[0] : g.item?.split("|")[0])).join(", ")}`,
    (d.senses || d.passive !== undefined) && `**Senses** ${[...(d.senses ?? []), d.passive !== undefined && `passive Perception ${d.passive}`].filter(Boolean).join(", ")}`,
    d.languages && `**Languages** ${d.languages.join(", ") || "—"}`,
    crRaw !== undefined && `**Challenge** ${crText(crRaw)}${typeof crRaw === "object" && crRaw?.lair ? ` (${crRaw.lair} in lair)` : ""}`,
  ];
  const sc: Raw[] = d.spellcasting ?? [];
  const scIn = (where: string) => sc.filter((s) => (s.displayAs ?? "trait") === where);
  return joinParts(
    `# ${d.name}`,
    `${sourceLine(store, d)}\n*${monsterType(d)}${d.alignment ? `, ${alignment(d.alignment)}` : ""}*`,
    lines.filter(Boolean).join("  \n"),
    table,
    details.filter(Boolean).join("  \n"),
    joinParts(...[...(d.trait ?? []), ...scIn("trait")].map(render)),
    section("Actions", [...(d.action ?? []), ...scIn("action")], d.actionHeader),
    section("Bonus Actions", [...(d.bonus ?? []), ...scIn("bonus")], d.bonusHeader),
    section("Reactions", [...(d.reaction ?? []), ...scIn("reaction")], d.reactionHeader),
    section("Legendary Actions", d.legendary, d.legendaryHeader ?? (d.legendary ? [`The ${d.isNamedCreature ? d.name : d.name.toLowerCase()} can take ${d.legendaryActions ?? 3} legendary actions.`] : undefined)),
    section("Mythic Actions", d.mythic, d.mythicHeader),
    legendaryGroup(store, d),
  );
}

function legendaryGroup(store: Store, d: Raw) {
  const ref = d.legendaryGroup;
  const g = ref && store.legendaryGroups.get(keyOf(ref.name, ref.source));
  if (!g) return "";
  return joinParts(
    section("Lair Actions", g.lairActions),
    section("Regional Effects", g.regionalEffects),
    section("Mythic Encounter", g.mythicEncounter),
  );
}

// --- items ---------------------------------------------------------------------

function itemTypeName(store: Store, type?: string) {
  if (!type) return "";
  const [abbr, src] = type.split("|");
  return store.itemTypes.get(`${abbr}|${src ?? ""}`.toLowerCase()) ?? store.itemTypes.get(abbr.toLowerCase()) ?? abbr;
}

export function itemSummary(store: Store, d: Raw) {
  const parts = [
    d.wondrous ? "Wondrous item" : itemTypeName(store, d.type ?? d.baseItem),
    d.rarity && d.rarity !== "none" ? d.rarity : "",
  ].filter(Boolean);
  let s = parts.join(", ");
  if (d.reqAttune) s += ` (requires attunement${typeof d.reqAttune === "string" ? ` ${tags(d.reqAttune)}` : ""})`;
  return s;
}

function item(store: Store, d: Raw) {
  const props = (d.property ?? []).map((p: any) => (typeof p === "string" ? p : p.uid ?? "").split("|")[0]);
  const facts = [
    d.value !== undefined && `**Value** ${d.value >= 100 ? `${d.value / 100} gp` : `${d.value} cp`}`,
    d.weight !== undefined && `**Weight** ${d.weight} lb.`,
    d.dmg1 && `**Damage** ${d.dmg1} ${({ B: "bludgeoning", P: "piercing", S: "slashing" } as Raw)[d.dmgType] ?? d.dmgType ?? ""}${d.dmg2 ? ` (versatile ${d.dmg2})` : ""}`,
    d.ac !== undefined && `**AC** ${d.ac}`,
    d.range && `**Range** ${d.range} ft.`,
    props.length && `**Properties** ${props.join(", ")}`,
    d.mastery && `**Mastery** ${d.mastery.map((m: any) => (typeof m === "string" ? m : m.uid).split("|")[0]).join(", ")}`,
    d.requires && `**Applies to** ${d.requires.map((r: Raw) => Object.entries(r).map(([k, v]) => (v === true ? k : `${k}: ${v}`)).join(" ")).join(" or ")}`,
    d.items && `**Contains** ${d.items.map((x: string) => x.split("|")[0]).join(", ")}`,
  ].filter(Boolean);
  return joinParts(`# ${d.name}`, `${sourceLine(store, d)}\n*${itemSummary(store, d)}*`, facts.join("  \n"), render(d.entries), render(d.additionalEntries));
}

// --- classes -------------------------------------------------------------------

function featureRefs(refs: any[] = []) {
  return refs.map((r) => (typeof r === "string" ? r : r.classFeature ?? r.subclassFeature));
}

function lookupClassFeature(store: Store, ref: string, cls: Raw) {
  const [name, className, classSrc, level, src] = ref.split("|");
  const classSource = classSrc || "PHB";
  return store.get("classfeature", name, src || classSource, { className, classSource, level });
}

function lookupSubclassFeature(store: Store, ref: string) {
  const [name, className, classSrc, subclassShortName, scSrc, level, src] = ref.split("|");
  const subclassSource = scSrc || "PHB";
  return store.get("subclassfeature", name, src || subclassSource, {
    className, classSource: classSrc || "PHB", subclassShortName, subclassSource, level,
  });
}

function profs(p: Raw = {}) {
  const fmt = (xs: any[] | undefined) => xs?.map((x) => (typeof x === "string" ? tags(x) : x.proficiency ? tags(x.proficiency) : x.choose ? `choose ${x.choose.count ?? 1} from ${x.choose.from.join(", ")}` : x.full ? tags(x.full) : JSON.stringify(x))).join(", ");
  const skills = p.skills?.map((s: Raw) => (s.choose ? `choose ${s.choose.count ?? 1} from ${s.choose.from.join(", ")}` : s.any ? `any ${s.any}` : Object.keys(s).join(", "))).join("; ");
  return [
    p.armor && `**Armor:** ${fmt(p.armor)}`,
    p.weapons && `**Weapons:** ${fmt(p.weapons)}`,
    p.tools && `**Tools:** ${fmt(p.tools)}`,
    skills && `**Skills:** ${skills}`,
  ].filter(Boolean).join("  \n");
}

function klass(store: Store, d: Raw) {
  const subclasses = (store.byCategory.get("subclass") ?? []).filter((s) => s.data.className === d.name && s.data.classSource === d.source);
  const features = featureRefs(d.classFeatures).map((ref) => {
    const f = lookupClassFeature(store, ref, d);
    const level = ref.split("|")[3];
    return f ? `### Level ${level}: ${f.name}\n\n${render(f.data.entries)}` : `### Level ${level}: ${ref.split("|")[0]}`;
  });
  return joinParts(
    `# ${d.name}`,
    sourceLine(store, d),
    [
      d.hd && `**Hit Die:** d${d.hd.faces}`,
      d.proficiency && `**Saving Throws:** ${d.proficiency.map((a: string) => ABIL[a]).join(", ")}`,
      d.spellcastingAbility && `**Spellcasting Ability:** ${ABIL[d.spellcastingAbility]}`,
    ].filter(Boolean).join("  \n"),
    profs(d.startingProficiencies),
    subclasses.length && `**${d.subclassTitle ?? "Subclasses"}:** ${subclasses.map((s) => `${s.name} (${s.source})`).join(", ")}`,
    "## Features",
    ...features,
  );
}

function subclass(store: Store, d: Raw) {
  const features = featureRefs(d.subclassFeatures).map((ref) => {
    const f = lookupSubclassFeature(store, ref);
    return f ? `### Level ${f.data.level}: ${f.name}\n\n${render(f.data.entries)}` : `### ${ref.split("|")[0]}`;
  });
  return joinParts(`# ${d.name}`, `${sourceLine(store, d)}\n*${d.className} subclass*`, ...features);
}

// --- everything else ---------------------------------------------------------------

export function prerequisite(pr: any[] | undefined): string {
  if (!pr?.length) return "";
  return pr.map((p: Raw) => Object.entries(p).map(([k, v]: [string, any]) => {
    switch (k) {
      case "level": return typeof v === "object" ? `${v.class?.name ?? ""} level ${v.level}`.trim() : `level ${v}`;
      case "ability": return v.map((a: Raw) => Object.entries(a).map(([ab, n]) => `${ABIL[ab] ?? ab} ${n}+`).join(" or ")).join(", ");
      case "race": case "species": return v.map((r: Raw) => r.displayEntry ?? `${r.name}${r.subrace ? ` (${r.subrace})` : ""}`).join(" or ");
      case "feat": case "optionalfeature": case "background": case "item":
        return v.map((x: any) => (typeof x === "string" ? x.split("|")[0] : x.name ?? JSON.stringify(x))).join(" or ");
      case "spell": return v.map((x: any) => tags(typeof x === "string" ? x.split("#")[0] : x.entry ?? "")).join(" or ");
      case "spellcasting": case "spellcasting2020": case "spellcastingFeature": case "spellcastingPrepared": return "the ability to cast at least one spell";
      case "proficiency": return v.map((x: Raw) => Object.entries(x).map(([a, b]) => `${b} ${a} proficiency`).join(", ")).join(" or ");
      case "other": case "otherSummary": return typeof v === "string" ? tags(v) : v.entry ?? "";
      case "campaign": return `${v.join(" or ")} campaign`;
      case "exclusiveFeatCategory": case "note": return "";
      default: return typeof v === "object" ? JSON.stringify(v) : `${k} ${v}`;
    }
  }).filter(Boolean).join(", ")).join("; or ");
}

function race(store: Store, d: Raw) {
  const ability = (d.ability ?? []).map((a: Raw) => Object.entries(a).map(([k, v]) => (k === "choose" ? `choose ${JSON.stringify(v)}` : `${ABIL[k] ?? k} ${signed(String(v))}`)).join(", ")).join("; ");
  return joinParts(
    `# ${d.name}${d.raceName ? ` (${d.raceName})` : ""}`,
    sourceLine(store, d),
    [
      d.size && `**Size:** ${d.size.map((s: string) => SIZE[s]).join(" or ")}`,
      d.speed !== undefined && `**Speed:** ${typeof d.speed === "number" ? `${d.speed} ft.` : speed(d.speed)}`,
      ability && `**Ability Scores:** ${ability}`,
    ].filter(Boolean).join("  \n"),
    render(d.entries),
  );
}

function generic(store: Store, e: Entry) {
  const d = e.data;
  const pre = prerequisite(d.prerequisite);
  const extra = [
    pre && `**Prerequisite:** ${pre}`,
    d.featureType && `**Type:** ${d.featureType.join(", ")}`,
    d.level !== undefined && e.category.endsWith("feature") && `**Level:** ${d.level}${d.className ? ` ${d.className}` : ""}${d.subclassShortName ? ` (${d.subclassShortName})` : ""}`,
    d.pantheon && `**Pantheon:** ${d.pantheon}`,
    d.alignment && e.category === "deity" && `**Alignment:** ${alignment(d.alignment)}`,
    d.domains && `**Domains:** ${d.domains.join(", ")}`,
    d.symbol && `**Symbol:** ${tags(d.symbol)}`,
    d.time && e.category === "action" && `**Time:** ${d.time.map((t: any) => (typeof t === "string" ? t : `${t.number} ${t.unit}`)).join(" or ")}`,
  ].filter(Boolean).join("  \n");
  const body = d.entries ?? d.entry ?? (d.rows || d.colLabels ? [{ ...d, type: "table", caption: undefined }] : undefined);
  return joinParts(`# ${d.name}`, sourceLine(store, d), extra, render(body), render(d.tables));
}

export function renderEntry(store: Store, e: Entry): string {
  return tags(renderRaw(store, e));
}

function renderRaw(store: Store, e: Entry): string {
  switch (e.category) {
    case "spell": return spell(store, e.data);
    case "monster": return monster(store, e.data);
    case "item": return item(store, e.data);
    case "class": return klass(store, e.data);
    case "subclass": return subclass(store, e.data);
    case "race": return race(store, e.data);
    default: return generic(store, e);
  }
}

/** One short line for search results. */
export function summary(store: Store, e: Entry): string {
  const d = e.data;
  switch (e.category) {
    case "spell": return spellLevelSchool(d);
    case "monster": return `CR ${crText(d.cr)} ${monsterType(d)}`;
    case "item": return itemSummary(store, d);
    case "subclass": return `${d.className} (${d.classSource}) subclass`;
    case "classfeature": return `${d.className} ${d.level}`;
    case "subclassfeature": return `${d.className} (${d.subclassShortName}) ${d.level}`;
    case "feat": case "optionalfeature": return prerequisite(d.prerequisite);
    default: return d.__prop !== e.category ? d.__prop : "";
  }
}
