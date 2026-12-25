// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3176: what counts as a bad answer for each setup step (contract t/3150#10). Checks use the pack's own schemas and
// functions, never copies of their rules. `failures` fail the answer; `warnings` are shown to the person.

import { z } from 'zod';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { BUILTIN_AI_MANIFEST } from '../../topic/builtinAi.js';
import { parseTopicManifestResult } from '../../topic/parse.js';
import { isTopicId } from '../../topic/topicId.js';
import { CAMP_KEY, CAMP_PREFIX, CAMP_ROLES, CAMP_SLOTS, TOPIC_LIMITS, plainText } from '../../topic/schema.js';
import { SoulDocumentSchema } from '../soulDocSchema.js';
import type { CampRef, StepInput } from './types.js';

export interface Checked<T> { result?: T; failures: string[]; warnings: string[]; dropped?: { item: string; reasons: string[] }[]; repairs?: number }

const t = (max: number) => plainText(max);

/** Parse with a schema; on failure list each problem by its path. */
function shape<S extends z.ZodType>(schema: S, raw: unknown): Checked<z.output<S>> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { result: parsed.data, failures: [], warnings: [] };
  return { failures: parsed.error.issues.slice(0, 15).map(i => `${i.path.join('.') || 'answer'}: ${i.message}`), warnings: [] };
}

type Entry = Record<string, unknown>;
const blank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.every(x => blank(x)));
/** A model often copies a template's empty entry for "none". Drop empty fields, then entries with nothing left. */
function tidy(list: unknown): unknown {
  if (!Array.isArray(list)) return list;
  return list
    .map(e => (e && typeof e === 'object' ? Object.fromEntries(Object.entries(e as Entry).filter(([, v]) => !blank(v))) : e))
    .filter(e => !blank(e) && !(typeof e === 'object' && Object.keys(e as Entry).length === 0));
}

const duplicates = (values: string[]) => [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];
const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []);
/** Plain word overlap (Jaccard); no embeddings, so it needs nothing beyond this file. */
export function similarity(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}
/** Stipulated thresholds, not validated. */
const NEAR_DUPLICATE = 0.8;

// ── Small slips the code fixes itself (t/3382, cause in t/3381#2) ──

function warnRepair(message: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'new-topic', level: 'warn', message });
  console.warn(`[new-topic] WARN ${message}`);
}

/**
 * The offered id a model meant: an unknown id that is exactly one offered id plus more letters or digits (offered ids are cut
 * mid-word, and the model completes the word). Anything else, or two possible matches, is returned as it came and refused as before.
 */
function offeredId(id: string, offered: readonly string[]): string {
  if (offered.includes(id)) return id;
  const meant = offered.filter(k => id.startsWith(k) && /^[a-z0-9]+$/i.test(id.slice(k.length)));
  return meant.length === 1 ? meant[0] : id;
}

// ── 1. Issue check ──

const CHECK_IDS = ['single_issue', 'two_sided', 'neutral_wording', 'clear_scope'] as const;
const verdict = z.looseObject({ pass: z.boolean(), reason: t(400) });
const issueAnswer = z.looseObject({
  checks: z.looseObject({ single_issue: verdict, two_sided: verdict, neutral_wording: verdict, clear_scope: verdict }),
  rewrites: z.array(z.looseObject({ sentence: t(TOPIC_LIMITS.issue), why: t(400), fixes: z.array(z.enum(CHECK_IDS)).min(1) })).max(3).default([]),
  topicId: z.string(),
  domainPhrase: t(TOPIC_LIMITS.domainPhrase),
  coreProposition: t(600),
  tensions: z.array(t(300)).max(20),
});

export function checkIssue(raw: unknown, input: StepInput<'issue'>): Checked<unknown> {
  const answer = raw as Entry | null;
  // With all four checks passed there is nothing to rewrite; an entry with no sentence is the template's.
  const rewrites = tidy(answer?.rewrites);
  const c = shape(issueAnswer, answer && { ...answer, rewrites: Array.isArray(rewrites) ? rewrites.filter(r => !blank((r as Entry).sentence)) : rewrites });
  if (!c.result) return c;
  const a = c.result;
  const failed = CHECK_IDS.filter(id => !a.checks[id].pass);
  if (failed.length > 0 && a.rewrites.length === 0) c.failures.push(`checks failed (${failed.join(', ')}) but no rewrite is offered`);
  for (const r of a.rewrites) if (!r.fixes.some(f => failed.includes(f))) c.failures.push(`rewrite "${String(r.sentence).slice(0, 60)}" names no check that failed`);
  if (!isTopicId(a.topicId)) c.failures.push(`topicId "${String(a.topicId).slice(0, 60)}" is not a valid topic id (lowercase words joined by hyphens, 3 to 40 characters, not a reserved word)`);
  c.result = { issue: input.issue, ...a };
  return c;
}

// ── 2. Sub-topics ──

const subtopicsAnswer = z.looseObject({
  subtopics: z.array(z.looseObject({ label: t(TOPIC_LIMITS.subtopic), description: t(1000), tensions: z.array(t(300)).min(1).max(3) })).min(10).max(15),
});

export function checkSubtopics(raw: unknown): Checked<unknown> {
  const c = shape(subtopicsAnswer, raw);
  if (!c.result) return c;
  const list = c.result.subtopics;
  for (const d of duplicates(list.map(s => s.label.toLowerCase()))) c.failures.push(`two sub-topics share the label "${d}"`);
  list.forEach((a, i) => list.slice(i + 1).forEach(b => {
    if (similarity(a.description, b.description) >= NEAR_DUPLICATE) c.warnings.push(`"${a.label}" and "${b.label}" read much alike`);
  }));
  return c;
}

// ── 3. Camps ──

const campsAnswer = z.looseObject({
  camps: z.array(z.looseObject({
    key: z.string().regex(CAMP_KEY), prefix: z.string().regex(CAMP_PREFIX), label: t(TOPIC_LIMITS.campLabel), role: z.enum(CAMP_ROLES),
    description: t(TOPIC_LIMITS.campDescription), proponents: z.array(t(200)).max(20),
  })),
  subjectLike: z.array(z.looseObject({ campKey: z.string(), reason: t(400) })).default([]),
  modules: z.looseObject({ policyActions: z.boolean(), empiricalFactCheck: z.boolean() }),
  /** One list for the whole topic, with no camp beside any name: nothing records that a real person holds a view. */
  /** Optional, so a model that leaves it out is not mistaken for one that had no names. */
  namesToAvoid: z.array(t(200)).max(100).optional(),
});

/** `name` as whole words inside `text`, ignoring case. */
const mentions = (text: string, name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'iu').test(text);
const usable = (names: string[]) => [...new Set(names.map(n => n.trim()).filter(n => n.length > 2))];

/** The manifest these camps would give, checked by the pack's own parser: reserved keys and prefixes, device names, duplicates. */
function manifestProblems(camps: { key: string; prefix: string; label: string; role: string; description: string }[], issue: string): string[] {
  const manifest = {
    packFormat: 1,
    topic: { id: 'draft-topic', name: 'Draft', issue, framing: { domainPhrase: 'draft' } },
    campsVersion: 1,
    camps: camps.map((c, i) => ({
      key: c.key, prefix: c.prefix, label: c.label, role: c.role, description: c.description,
      color: BUILTIN_AI_MANIFEST.camps[0].color, glyph: 'circle', slot: CAMP_SLOTS[i % CAMP_SLOTS.length],
      taxonomyFile: `${c.key}.json`, persona: `personas/${c.key}.soul.json`, variants: [],
    })),
    situations: { prefix: 'sit', file: 'situations.json' },
    license: 'draft',
  };
  const parsed = parseTopicManifestResult(manifest);
  return parsed.ok ? [] : parsed.issues.map(i => `${i.path}: ${i.message}`);
}

function tidyCamps(raw: unknown): unknown {
  const answer = raw as Entry | null;
  if (!answer || !Array.isArray(answer.camps)) return raw;
  // The model suggests no key texts (it invents them), and names no one beside a camp: drop either if it sends them anyway.
  const camps = (answer.camps as Entry[]).map(camp => {
    const { keyTexts: _keyTexts, namedProponents: _named, ...rest } = camp ?? {};
    return { ...rest, proponents: tidy(rest.proponents) ?? [] };
  });
  return { ...answer, camps, namesToAvoid: tidy(answer.namesToAvoid), subjectLike: Array.isArray(answer.subjectLike) ? (tidy(answer.subjectLike) as Entry[]).filter(x => !blank(x.campKey)) : answer.subjectLike };
}

export function checkCamps(raw: unknown, input: StepInput<'camps'>): Checked<unknown> {
  const c = shape(campsAnswer, tidyCamps(raw));
  if (!c.result) return c;
  const camps = c.result.camps;
  if (camps.length !== input.roles.length) c.failures.push(`${input.roles.length} camps are needed, got ${camps.length}`);
  for (const role of input.roles) if (!camps.some(x => x.role === role)) c.failures.push(`no camp has the role "${role}"`);
  c.failures.push(...manifestProblems(camps, input.issue));
  camps.forEach((a, i) => camps.slice(i + 1).forEach(b => {
    if (similarity(a.description, b.description) >= NEAR_DUPLICATE) c.warnings.push(`camps "${a.label}" and "${b.label}" read much alike`);
  }));
  // Sorted, so the order says nothing about which camp a name came with.
  const listed = c.result.namesToAvoid;
  const names = [...new Map((listed ?? []).map(n => [n.toLowerCase(), n])).values()].sort((a, b) => a.localeCompare(b));
  if (listed) c.result.namesToAvoid = names;
  else c.warnings.push('the answer has no namesToAvoid list, so personas cannot be checked against it');
  // Neither field may hold a name: both are stored beside a camp.
  for (const camp of camps) {
    for (const entry of camp.proponents) {
      if (usable(names).some(n => mentions(entry, n))) c.failures.push(`camp "${camp.label}": the proponent "${entry}" names someone; give kinds of people, not names`);
    }
    for (const n of usable(names)) if (mentions(camp.description, n)) c.failures.push(`camp "${camp.label}": the description names "${n}"; a description names no one`);
  }
  return c;
}

const contrastAnswer = z.looseObject({
  contrast: z.array(z.looseObject({ subtopic: z.string(), views: z.array(z.looseObject({ campKey: z.string(), paragraph: t(1500) })) })).length(2),
});

/**
 * A number written in digits, alone or joined to a unit ("500MW", "$3bn"). Not one that is part of a name (CO2, PM2.5, COVID-19, GPT-4.5),
 * nor 3D, 5G or an ordinal such as 19th (t/3294).
 */
const BARE_NUMBER = /(?<![A-Za-z\d-])(?<!\d[.,])\d+(?!\d)(?!(?:D|G|st|nd|rd|th)(?![A-Za-z]))/;
/** A number, with any unit joined to it, that the person may already have typed into a sub-topic. One followed by a separate unit word is a claim, never that. */
const TYPED_NUMBER = /(?<![A-Za-z\d.,-])\d+(?:[.,]\d+)*[A-Za-z]*(?![A-Za-z\d])(?!\s*(?:%|percent|billion|million|trillion))/g;

function statesAFigure(paragraph: string, typed: ReadonlySet<string>): boolean {
  const rest = paragraph.replace(TYPED_NUMBER, n => (typed.has(n) ? '' : n));
  return UNSUPPORTED.test(rest) || BARE_NUMBER.test(rest);
}

/** Completes a cut sub-topic id in the comparison's rows, in place; returns how many. */
function repairRowIds(rows: { subtopic: string }[], offered: readonly string[]): number {
  let repairs = 0;
  for (const row of rows) {
    const id = offeredId(row.subtopic, offered);
    if (id === row.subtopic) continue;
    warnRepair(`comparison: sub-topic id "${row.subtopic}" read as "${id}"`);
    row.subtopic = id;
    repairs++;
  }
  return repairs;
}

/** `asked` is the wording of the compared sub-topics: its numbers are part of the question, so a paragraph may repeat them (t/3292). */
export function checkContrast(raw: unknown, camps: CampRef[], subtopicIds: string[], namesToAvoid?: string[], asked = ''): Checked<unknown> {
  const own = new Set(asked.match(TYPED_NUMBER) ?? []);
  const c = shape(contrastAnswer, raw);
  if (!c.result) return c;
  // t/3257: a paragraph carries no source, so no figure, year, web address or listed name.
  if (!namesToAvoid) c.warnings.push('the comparison was not checked for names: the input has no namesToAvoid list');
  c.repairs = repairRowIds(c.result.contrast, subtopicIds);
  for (const row of c.result.contrast) {
    for (const view of row.views) {
      const where = `sub-topic "${row.subtopic}", camp "${view.campKey}"`;
      if (statesAFigure(view.paragraph, own)) c.failures.push(`${where}: the paragraph gives a figure, a year or a web address`);
      for (const name of usable(namesToAvoid ?? [])) if (mentions(view.paragraph, name)) c.failures.push(`${where}: the paragraph names "${name}", a listed name`);
    }
  }
  for (const id of subtopicIds) {
    const row = c.result.contrast.find(r => r.subtopic === id);
    if (!row) { c.failures.push(`sub-topic "${id}" is not compared`); continue; }
    for (const camp of camps) if (!row.views.some(v => v.campKey === camp.key)) c.failures.push(`sub-topic "${id}" has no paragraph for camp "${camp.key}"`);
  }
  return c;
}

// ── 4. Starting points ──

const CATEGORIES = ['Beliefs', 'Desires', 'Intentions'] as const;
const WORD: Record<(typeof CATEGORIES)[number], string> = { Beliefs: 'Belief', Desires: 'Desire', Intentions: 'Intention' };
/** The taxonomy writes "A Belief", "A Desire", "An Intention". */
const opening = (category: (typeof CATEGORIES)[number]) => `${category === 'Intentions' ? 'An' : 'A'} ${WORD[category]}`;
/** The aim of step 4; fewer is a warning, never a failure. */
const PER_CATEGORY = 5, SITUATIONS = 10;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PARTS = String.raw`[\s\S]+?Encompasses:[\s\S]+?Excludes:[\s\S]+`;
/** Numbers and web addresses a seed cannot support. */
const UNSUPPORTED = /https?:\/\/|www\.|\b\d[\d,.]*\s*(%|percent|billion|million|trillion)|\b(19|20)\d\d\b/i;

const seed = z.looseObject({ label: t(200), description: t(2000), rationale: t(1000), subtopics: z.array(z.string()).min(1) });
const campSeed = seed.extend({ category: z.enum(CATEGORIES) });
const situationSeed = seed.extend({ interpretations: z.record(z.string(), t(1000)) });

/** The section words of a description. The check wants each followed by a colon. */
const SECTIONS = ['Encompasses', 'Excludes'] as const;

/** Adds the colon to the first of each section word that starts a sentence or a line without one; a word inside a sentence is left. */
function addColons(item: { description: string }): string[] {
  const changes: string[] = [];
  for (const word of SECTIONS) {
    const start = new RegExp(String.raw`(^|[.!?]\s+|\n\s*)${word}(?=[:\s])`).exec(item.description);
    if (!start) continue;
    const after = start.index + start[0].length;
    if (item.description[after] === ':') continue;
    item.description = `${item.description.slice(0, after)}:${item.description.slice(after)}`;
    changes.push(`colon added after "${word}"`);
  }
  return changes;
}

interface ItemRules<T> {
  schema: z.ZodType<T>;
  describe: (item: T) => string[];
  /** Fixes a small slip in the item itself before it is judged; says what it changed. */
  repair?: (item: T) => string[];
}

/** Repairs an item in place; returns one line per change. */
function repairItem<T extends { description: string; subtopics: string[] }>(item: T, offered: readonly string[], rules: ItemRules<T>): string[] {
  const changes: string[] = [];
  const ids = item.subtopics.map(id => {
    const meant = offeredId(id, offered);
    if (meant !== id) changes.push(`sub-topic id "${id}" read as "${meant}"`);
    return meant;
  });
  item.subtopics = [...new Set(ids)];
  return [...changes, ...addColons(item), ...(rules.repair?.(item) ?? [])];
}

/** Each item is checked on its own: one bad item does not cost the person the good ones. */
function items<T extends { label: string; description: string; subtopics: string[] }>(raw: unknown, input: StepInput<'seeds'>, rules: ItemRules<T>): Checked<T[]> {
  // A model sometimes returns the list itself; refusing that only buys a retry.
  const list = Array.isArray(raw) ? raw : (raw as { proposals?: unknown })?.proposals;
  if (!Array.isArray(list) || list.length === 0) return { failures: ['"proposals" is missing or empty'], warnings: [] };
  const offered = input.subtopics.map(s => s.id);
  const known = new Set(offered);
  const taken = new Set(input.existing.map(e => e.label.toLowerCase()));
  const good: T[] = [];
  const dropped: { item: string; reasons: string[] }[] = [];
  let repairs = 0;
  for (const entry of list) {
    const parsed = shape(rules.schema, entry);
    const reasons = [...parsed.failures];
    const item = parsed.result;
    if (item) {
      for (const change of repairItem(item, offered, rules)) { warnRepair(`"${item.label.slice(0, 120)}": ${change}`); repairs++; }
      reasons.push(...rules.describe(item));
      if (taken.has(item.label.toLowerCase())) reasons.push('the label is already used');
      if (item.subtopics.some(id => !known.has(id))) reasons.push('it names a sub-topic id that does not exist');
      // Everything stored is checked, not only the description.
      const stored = [item.label, item.description, ...Object.values(item as Entry).flatMap(v => (typeof v === 'string' ? [v] : v && !Array.isArray(v) ? Object.values(v as Entry) : []))];
      if (stored.some(v => UNSUPPORTED.test(String(v)))) reasons.push('it gives a number, year or web address with no source');
    }
    if (item && reasons.length === 0) { good.push(item); taken.add(item.label.toLowerCase()); }
    else dropped.push({ item: String((entry as { label?: unknown })?.label ?? 'unnamed').slice(0, 120), reasons });
  }
  return { result: good, dropped, repairs, warnings: [], failures: dropped.map(d => `"${d.item}": ${d.reasons.join('; ')}`) };
}

export function checkCampSeeds(raw: unknown, input: StepInput<'seeds'>, camp: CampRef): Checked<unknown[]> {
  const checked = items(raw, input, {
    schema: campSeed,
    // Intentions only: "… discourse to X" becomes "… discourse that aims to X"; nothing else in the text changes.
    repair: item => {
      const slip = new RegExp(`^(An Intention within ${escape(camp.label)} discourse) to `);
      if (item.category !== 'Intentions' || !slip.test(item.description)) return [];
      item.description = item.description.replace(slip, '$1 that aims to ');
      return ['"discourse to" read as "discourse that aims to"'];
    },
    describe: item => new RegExp(`^${opening(item.category)} within ${escape(camp.label)} discourse that ${PARTS}`).test(item.description)
      ? [] : [`the description is not in the form "${opening(item.category)} within ${camp.label} discourse that … Encompasses: … Excludes: …"`],
  });
  if (checked.result) {
    const good = checked.result;
    for (const category of CATEGORIES) {
      const n = good.filter(i => i.category === category).length;
      if (n < PER_CATEGORY) checked.warnings.push(`only ${n} of ${PER_CATEGORY} ${category}`);
    }
    const uncovered = input.subtopics.filter(s => !good.some(i => i.subtopics.includes(s.id)));
    if (uncovered.length > 0) checked.warnings.push(`no idea serves: ${uncovered.map(s => s.label).join(', ')}`);
  }
  return checked;
}

export function checkSituations(raw: unknown, input: StepInput<'seeds'>): Checked<unknown[]> {
  const checked = items(raw, input, {
    schema: situationSeed,
    repair: item => {
      const slip = /^A situation concept where /;
      if (!slip.test(item.description)) return [];
      item.description = item.description.replace(slip, 'A situation concept that arises where ');
      return ['"where" read as "that arises where"'];
    },
    describe: item => {
      const out: string[] = [];
      if (!new RegExp(`^A situation concept that ${PARTS}`).test(item.description)) out.push('the description is not in the form "A situation concept that … Encompasses: … Excludes: …"');
      const readings = input.camps.map(c => item.interpretations[c.key]);
      input.camps.forEach((c, i) => { if (!readings[i]) out.push(`no interpretation for camp "${c.key}"`); });
      if (readings.some((a, i) => !!a && readings.slice(i + 1).some(b => !!b && similarity(a, b) >= NEAR_DUPLICATE))) out.push('two camps read it the same way');
      return out;
    },
  });
  if (checked.result && checked.result.length < SITUATIONS) checked.warnings.push(`only ${checked.result.length} of ${SITUATIONS} situations`);
  return checked;
}

// ── 5. Personas ──

export function checkPersona(raw: unknown, input: StepInput<'personas'>, camp: CampRef): Checked<unknown> {
  // Code, not the model, sets the camp and its label.
  const c = shape(SoulDocumentSchema, { ...(raw as object), pov: camp.key, label: camp.label, tag: undefined });
  if (!c.result) return c;
  // Only names on the two lists: the kinds of people in `proponents` are ordinary words a persona may use.
  const body = JSON.stringify(c.result);
  if (!input.namesToAvoid) c.warnings.push('the names the AI listed were not checked: the input has no namesToAvoid list');
  for (const name of usable([...(input.namesToAvoid ?? []), ...input.keyTextAuthors])) {
    if (mentions(body, name)) c.failures.push(`it names "${name}", a listed name; a persona names no one`);
  }
  return c;
}
