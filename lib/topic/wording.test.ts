// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2741: the wording contract (registry, strict check, tolerant read), the intro file, the two contexts' accessors, the public form, the loader and
// the committed JSON files. Ruling t/2740#9: reading is tolerant, checking is strict, the wording file is not in the public form, limits hold the AI values.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_AI_CAMP_WORLDVIEW, BUILTIN_AI_CONTEXT, PublicTopicSchema, WORDING_LIMITS, WORDING_SLOTS, WORDING_SLOT_IDS, checkIntro, checkWording, createPageTopicContext, createTopicContext,
  parseTopicManifest, parsePublicTopic, readIntro, readWording, toPublicTopic, wordingSlotsJson,
} from './browser.js';
import { createTopicLoader } from './loader.js';
import { parseIgnoringUnknownKeys } from './ignoreUnknown.js';
import { generateIntroJsonSchema, generateWordingJsonSchema } from './jsonSchema.js';
import type { TopicReader } from './reader.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const here = (p: string): string => path.resolve(HERE, p);
const json = (p: string): unknown => JSON.parse(readFileSync(here(p), 'utf8'));
const PACK_A = '__fixtures__/two-pack/pack-a';
const manifestA = (): unknown => json(`${PACK_A}/topic.json`);
const facts = { campKeys: ['builder', 'steward', 'witness'], prefixes: ['bld', 'stw', 'wit'] };
const wordingA = (): { wordingFormat: number; slots: Record<string, unknown> } => json(`${PACK_A}/wording/wording.json`) as never;

describe('the wording registry', () => {
  it('has one metadata entry per schema slot, and the emitted JSON leaves out usedBy', () => {
    expect(WORDING_SLOTS.map((s) => s.id).sort()).toEqual([...WORDING_SLOT_IDS].sort());
    const out = wordingSlotsJson() as { slots: Record<string, unknown>[] };
    expect(out.slots).toHaveLength(WORDING_SLOTS.length);
    for (const s of out.slots) expect(s).not.toHaveProperty('usedBy');
  });
  it('pins the slot ids', () => {
    expect([...WORDING_SLOT_IDS].sort()).toEqual([
      'audienceDeltas', 'campBlock', 'campClassificationGuidance', 'campVoice', 'campWorldview', 'claimAttributionExamples', 'cruxExamples', 'domainScope', 'domainShortName', 'domainVocabulary',
      'explainerExamples', 'perspectiveProfiles', 'reflectionDescriptionExample', 'reframingMetaphors', 'steelmanVocabulary', 'topicStructureExamples', 'workedExamples',
    ]);
  });
  it('the committed generated files equal what the code generates', () => {
    expect(json('../../taxonomy/schemas/wording.schema.json')).toEqual(JSON.parse(JSON.stringify(generateWordingJsonSchema())));
    expect(json('../../taxonomy/schemas/intro.schema.json')).toEqual(JSON.parse(JSON.stringify(generateIntroJsonSchema())));
    expect(json('../../taxonomy/schemas/wording.slots.json')).toEqual(JSON.parse(JSON.stringify(wordingSlotsJson())));
  });
});

describe('wording: strict check', () => {
  it('accepts the fixture pack', () => expect(checkWording(wordingA(), facts)).toEqual([]));
  it('refuses an unknown slot, an unknown key in a value, a wrong kind and an over-limit value', () => {
    const w = wordingA();
    expect(checkWording({ ...w, slots: { ...w.slots, nope: 'x' } }, facts).length).toBeGreaterThan(0);
    expect(checkWording({ ...w, slots: { ...w.slots, domainVocabulary: [{ term: 't', definition: 'd', extra: 1 }] } }, facts).length).toBeGreaterThan(0);
    expect(checkWording({ ...w, slots: { ...w.slots, topicStructureExamples: ['not text'] } }, facts).length).toBeGreaterThan(0);
    expect(checkWording({ ...w, slots: { ...w.slots, topicStructureExamples: 'x'.repeat(WORDING_LIMITS.topicStructureExamples.text + 1) } }, facts).length).toBeGreaterThan(0);
  });
  it('refuses a camp-keyed slot that is not exactly the manifest camp keys, a claim example for a camp the topic lacks, and a foreign node-id prefix', () => {
    const w = wordingA();
    expect(checkWording({ ...w, slots: { campVoice: { builder: 'a', steward: 'b' } } }, facts)[0].message).toMatch(/camp keys/);
    expect(checkWording({ ...w, slots: { claimAttributionExamples: [{ campKey: 'accelerationist', bdiCategory: 'beliefs', text: 't' }] } }, facts)[0].message).toMatch(/not a camp/);
    expect(checkWording({ ...w, slots: { workedExamples: { 'pov-aphorism': 'see acc-beliefs-012' } } }, facts)[0].message).toMatch(/prefixes/);
    expect(checkWording({ ...w, slots: { workedExamples: { 'pov-aphorism': 'see bld-beliefs-012' } } }, facts)).toEqual([]);
  });
  it('a partial byKey accepts a subset of its closed keys and refuses a key outside it', () => {
    expect(checkWording({ wordingFormat: 1, slots: { workedExamples: { 'edge-discovery': 'x' } } }, facts)).toEqual([]);
    expect(checkWording({ wordingFormat: 1, slots: { workedExamples: { other: 'x' } } }, facts).length).toBeGreaterThan(0);
  });
  it('allows newlines in prompt text but not other control characters', () => {
    expect(checkWording({ wordingFormat: 1, slots: { topicStructureExamples: 'line one\nline two\ttab' } }, facts)).toEqual([]);
    expect(checkWording({ wordingFormat: 1, slots: { topicStructureExamples: 'bell\u0007' } }, facts).length).toBeGreaterThan(0);
  });
});

describe('wording: tolerant read', () => {
  it('reads the fixture pack with no warning', () => {
    const r = readWording(wordingA(), facts);
    expect(r.warnings).toEqual([]);
    expect(Object.keys(r.slots).sort()).toEqual(Object.keys(wordingA().slots).sort());
  });
  it('ignores an unknown slot, treats a malformed or cross-check-failing slot as absent, and keeps the rest', () => {
    const w = wordingA();
    const r = readWording({ ...w, slots: { ...w.slots, futureSlot: 1, topicStructureExamples: 7, campVoice: { builder: 'a' } } }, facts);
    expect(r.slots.campVoice).toBeUndefined();
    expect(r.slots.topicStructureExamples).toBeUndefined();
    expect(r.slots.domainVocabulary).toBeDefined();
    expect(r.warnings).toHaveLength(3);
    expect(r.warnings.join('|')).toMatch(/futureSlot/);
  });
  it('never throws: a non-object, a newer format and a missing slots object leave every slot absent', () => {
    for (const raw of [null, 5, [], { wordingFormat: 2, slots: {} }, { wordingFormat: 1 }, { slots: {} }]) {
      const r = readWording(raw, facts);
      expect(r.slots).toEqual({});
      expect(r.warnings).toHaveLength(1);
    }
  });
});

describe('intro file', () => {
  const intro = (): Record<string, unknown> => json(`${PACK_A}/wording/intro.json`) as never;
  it('accepts the fixture, and refuses an unknown field or wrong camp keys when strict', () => {
    expect(checkIntro(intro(), facts.campKeys)).toEqual([]);
    expect(checkIntro({ ...intro(), extra: 1 }, facts.campKeys).length).toBeGreaterThan(0);
    expect(checkIntro({ ...intro(), voices: { builder: 'x' } }, facts.campKeys)[0].message).toMatch(/camp keys/);
  });
  it('reads tolerantly', () => {
    const r = readIntro({ ...intro(), extra: 1, heroBody: 9, voices: { builder: 'x' } }, facts.campKeys);
    expect(r.fields.heroTitle).toBeDefined();
    expect(r.fields.heroBody).toBeUndefined();
    expect(r.fields.voices).toBeUndefined();
    expect(r.warnings).toHaveLength(3);
    expect(readIntro('nope', facts.campKeys).fields).toEqual({});
  });
  it('is plain text: markup in a field is refused', () => {
    expect(checkIntro({ introFormat: 1, heroTitle: '<b>x</b>' }, facts.campKeys).length).toBeGreaterThan(0);
  });
});

describe('the AI values fit the limits (t/2740#9 change 3)', () => {
  // Measured on origin/main (2026-12-22) from the debate library's own constants: 9 metaphors (longest line 224), 35 vocabulary lines (longest 110), five
  // audience deltas (the whole block 5263 characters), the three crux examples inside a 9000 character window. t/2752 writes the AI pack's real file and
  // its test loads the real values; these numbers keep the headroom honest until then.
  it('keeps every limit at least 1.5x the measured AI value', () => {
    expect(WORDING_LIMITS.reframingMetaphors.items).toBeGreaterThanOrEqual(9 * 1.5);
    expect(WORDING_LIMITS.reframingMetaphors.prompt).toBeGreaterThanOrEqual(224 * 1.5);
    expect(WORDING_LIMITS.domainVocabulary.items).toBeGreaterThanOrEqual(35 * 1.5);
    expect(WORDING_LIMITS.domainVocabulary.definition).toBeGreaterThanOrEqual(110 * 1.5);
    expect(WORDING_LIMITS.audienceDeltas.text).toBeGreaterThanOrEqual(5263 / 5 * 1.5);
    expect(WORDING_LIMITS.cruxExamples.analysis).toBeGreaterThanOrEqual(9000 / 3 * 1.5);
  });
});

describe('contexts', () => {
  const pack = (): ReturnType<typeof parseTopicManifest> => parseTopicManifest(manifestA(), 'pack-a');
  const read = readWording(wordingA(), facts);
  const intro = readIntro(json(`${PACK_A}/wording/intro.json`), facts.campKeys);
  const whole = createTopicContext(pack(), { packRoot: 'x', wording: read.slots, intro: intro.fields });

  it('the whole context exposes summary, wording and intro', () => {
    expect(whole.summary).toMatch(/tidal power/);
    expect(whole.wording('campVoice')?.builder).toMatch(/Builders/);
    expect(whole.wording('cruxExamples')).toBeUndefined();
    expect(whole.intro.heroTitle).toMatch(/tidal/);
  });
  it('the built-in AI context reads as before: no wording, no intro, summary is the issue', () => {
    expect(BUILTIN_AI_CONTEXT.wordingSlots).toEqual({});
    expect(BUILTIN_AI_CONTEXT.intro).toEqual({});
    expect(BUILTIN_AI_CONTEXT.summary).toBe(BUILTIN_AI_CONTEXT.issue);
    expect(BUILTIN_AI_CONTEXT.wording('campVoice')).toBeUndefined();
  });
  it('the public form carries summary and intro, never the wording slots, and the page context matches', () => {
    const form = toPublicTopic(whole);
    expect(form.summary).toBe(whole.summary);
    expect(form.intro).toEqual(whole.intro);
    expect(JSON.stringify(form)).not.toMatch(/campVoice|wordingSlots/);
    expect(PublicTopicSchema.safeParse({ ...form, wording: {} }).success).toBe(false);
    const page = createPageTopicContext('tidal-power', form);
    expect(page.summary).toBe(whole.summary);
    expect(page.intro).toEqual(whole.intro);
    expect(page.wordingSlots).toEqual({});
    expect(page.wording('campVoice')).toBeUndefined();
    expect(createPageTopicContext('tidal-power', form, { wording: read.slots }).wording('campVoice')?.builder).toMatch(/Builders/);
  });
  it('summary falls back to the issue and a form without summary round-trips', () => {
    const form = toPublicTopic(BUILTIN_AI_CONTEXT);
    expect(form).not.toHaveProperty('summary');
    expect(form).not.toHaveProperty('intro');
    expect(createPageTopicContext('ai-policy', form).summary).toBe(BUILTIN_AI_CONTEXT.issue);
  });
});

describe('the loader reads the wording and intro files tolerantly', () => {
  function readerOf(files: Record<string, string | Error | null>): TopicReader {
    return {
      async readText(p) {
        const f = files[p];
        if (f instanceof Error) throw f;
        return f ?? null;
      },
    };
  }
  const text = (p: string): string => readFileSync(here(`${PACK_A}/${p}`), 'utf8');
  const base = (): Record<string, string> => ({ 'topic.json': text('topic.json'), 'wording/wording.json': text('wording/wording.json'), 'wording/intro.json': text('wording/intro.json') });

  it('loads the slots and the intro fields', async () => {
    const warns: string[] = [];
    const ctx = await createTopicLoader(readerOf(base()), { packRoot: 'r', warn: (_l, m) => warns.push(m) }).load();
    expect(ctx.wording('domainVocabulary')).toHaveLength(2);
    expect(ctx.intro.sampleQuestion).toBeDefined();
    expect(warns).toEqual([]);
  });
  it('a missing, unreadable or non-JSON file leaves everything absent with a warning and the topic still loads', async () => {
    for (const bad of [null, new Error('boom'), 'not json']) {
      const warns: string[] = [];
      const ctx = await createTopicLoader(readerOf({ ...base(), 'wording/wording.json': bad, 'wording/intro.json': bad }), { packRoot: 'r', warn: (l, m) => warns.push(`${l}:${m}`) }).load();
      expect(ctx.id).toBe('tidal-power');
      expect(ctx.wordingSlots).toEqual({});
      expect(ctx.intro).toEqual({});
      expect(warns.length).toBe(2);
    }
  });
  it('a changed wording file refreshes the context', async () => {
    let now = 0;
    const files = base();
    const loader = createTopicLoader(readerOf(files), { packRoot: 'r', warn: () => undefined, now: () => now, ttlMs: 10 });
    const first = await loader.load();
    files['wording/wording.json'] = JSON.stringify({ wordingFormat: 1, slots: { topicStructureExamples: 'changed' } });
    now = 100;
    const second = await loader.load();
    expect(first.wording('topicStructureExamples')).toBeUndefined();
    expect(second.wording('topicStructureExamples')).toBe('changed');
  });
});

describe('fixture packs', () => {
  it('both manifests validate and both wording and intro files check clean', () => {
    for (const p of ['pack-a', 'pack-b']) {
      const m = parseTopicManifest(json(`__fixtures__/two-pack/${p}/topic.json`), p);
      const f = { campKeys: m.camps.map((c) => c.key), prefixes: m.camps.map((c) => c.prefix) };
      expect(checkWording(json(`__fixtures__/two-pack/${p}/wording/wording.json`), f)).toEqual([]);
      expect(checkIntro(json(`__fixtures__/two-pack/${p}/wording/intro.json`), f.campKeys)).toEqual([]);
      expect(m.topic.framing.examples).toBe('wording/wording.json');
    }
  });
});

describe('t/2781: tolerant reads strip unknown keys, flags, steelmanVocabulary, format floor, log prefix', () => {
  const wordingOf = (slots: Record<string, unknown>) => ({ wordingFormat: 1, slots });

  it('a slot value with an unknown key is kept without it, with one warning; the strict check still refuses it', () => {
    const slot = [{ term: 't', definition: 'd', future: 1 }];
    const r = readWording(wordingOf({ domainVocabulary: slot }), facts);
    expect(r.slots.domainVocabulary).toEqual([{ term: 't', definition: 'd' }]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/unknown key/);
    expect(checkWording(wordingOf({ domainVocabulary: slot }), facts).length).toBeGreaterThan(0);
    expect(readWording(wordingOf({ domainVocabulary: [{ term: 't', future: 1 }] }), facts).slots.domainVocabulary).toBeUndefined();
  });
  it('an intro field with an unknown key inside is kept without it', () => {
    const r = readIntro({ introFormat: 1, steps: [{ title: 'Ask', text: 'Go.', extra: 1 }] }, facts.campKeys);
    expect(r.fields.steps).toEqual([{ title: 'Ask', text: 'Go.' }]);
    expect(r.warnings).toHaveLength(1);
  });
  it('refuses a format number below 1, a fraction or a non-number, and still reads format 1', () => {
    for (const f of [0, -1, 1.5, '1', null]) {
      expect(readWording({ wordingFormat: f, slots: {} }, facts).warnings).toHaveLength(1);
      expect(readIntro({ introFormat: f }, facts.campKeys).warnings).toHaveLength(1);
    }
    expect(readWording({ wordingFormat: 1, slots: {} }, facts).warnings).toEqual([]);
  });
  it('promptInput is on every registry entry; only explainerExamples, perspectiveProfiles and steelmanVocabulary are false; slots.json carries it', () => {
    for (const s of WORDING_SLOTS) expect(typeof s.promptInput).toBe('boolean');
    expect(WORDING_SLOTS.filter((s) => !s.promptInput).map((s) => s.id).sort()).toEqual(['explainerExamples', 'perspectiveProfiles', 'steelmanVocabulary']);
  });
  it('two marks (t/2869): a new slot forces a choice about page copy and about never being authored', () => {
    expect(WORDING_SLOTS.filter((s) => s.pageCopy).map((s) => s.id).sort()).toEqual(['explainerExamples', 'perspectiveProfiles']);
    expect(WORDING_SLOTS.filter((s) => s.neverAuthored).map((s) => s.id)).toEqual(['domainScope', 'campBlock']);
    const emitted = (wordingSlotsJson() as { slots: { id: string; pageCopy?: boolean; neverAuthored?: boolean }[] }).slots;
    expect(emitted.filter((s) => s.pageCopy).map((s) => s.id).sort()).toEqual(['explainerExamples', 'perspectiveProfiles']);
    expect(emitted.filter((s) => s.neverAuthored).map((s) => s.id)).toEqual(['domainScope', 'campBlock']);
    for (const s of (wordingSlotsJson() as { slots: Record<string, unknown>[] }).slots) expect(s).toHaveProperty('promptInput');
  });
  it('steelmanVocabulary is a partial camp-keyed list: a subset of camps passes, an unknown camp or an over-limit entry does not', () => {
    expect(checkWording(wordingOf({ steelmanVocabulary: { builder: ['progress', 'speed'] } }), facts)).toEqual([]);
    expect(checkWording(wordingOf({ steelmanVocabulary: { other: ['x'] } }), facts)[0].message).toMatch(/camp keys/);
    expect(checkWording(wordingOf({ steelmanVocabulary: { builder: [] } }), facts).length).toBeGreaterThan(0);
    expect(checkWording(wordingOf({ steelmanVocabulary: { builder: ['x'.repeat(WORDING_LIMITS.steelmanVocabulary.text + 1)] } }), facts).length).toBeGreaterThan(0);
    expect(readWording(wordingOf({ steelmanVocabulary: { builder: ['progress'] } }), facts).slots.steelmanVocabulary).toEqual({ builder: ['progress'] });
  });
  it('the loader prefixes a named file that did not load with PACK_CONTENT_UNREADABLE kind and topic', async () => {
    const warns: string[] = [];
    const text = (p: string): string => readFileSync(here(`${PACK_A}/${p}`), 'utf8');
    const reader: TopicReader = { readText: async (p) => (p === 'topic.json' ? text('topic.json') : null) };
    await createTopicLoader(reader, { packRoot: 'r', warn: (_l, m) => warns.push(m) }).load();
    expect(warns.some((w) => w.includes('PACK_CONTENT_UNREADABLE kind=wording topic=tidal-power'))).toBe(true);
    expect(warns.some((w) => w.includes('PACK_CONTENT_UNREADABLE kind=intro topic=tidal-power'))).toBe(true);
  });
  it('parseIgnoringUnknownKeys keeps every other check: a wrong type still fails', () => {
    expect(parseIgnoringUnknownKeys(PublicTopicSchema, { nope: 1 }).ok).toBe(false);
  });
  it('version skew: a client one release older loads a newer server answer with extra keys at every level, and the strict schema refuses it', () => {
    const form = toPublicTopic(BUILTIN_AI_CONTEXT) as unknown as Record<string, unknown>;
    const camps = (form.camps as Record<string, unknown>[]).map((c, i) => ({ ...c, newCampField: 1, ...(i === 0 ? { glyph: { paths: ['M0 0 L1 1'], newGlyphField: 1 } } : {}) }));
    const newer = { ...form, futureTop: { a: 1 }, camps, modules: { ...(form.modules as object), futureModule: true } };
    expect(PublicTopicSchema.safeParse(newer).success).toBe(false);
    const warns: string[] = [];
    const page = createPageTopicContext('ai-policy', newer, { warn: (m) => warns.push(m) });
    expect(page.camps).toHaveLength(BUILTIN_AI_CONTEXT.camps.length);
    expect(page.camps[0].glyph).toEqual({ paths: ['M0 0 L1 1'] });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(/futureTop/);
    expect(() => parsePublicTopic({ ...newer, name: '' })).toThrow();
  });
});

describe('campBlock (t/2787, PowerShell t/2744)', () => {
  const wordingOf = (slots: Record<string, unknown>) => ({ wordingFormat: 1, slots });
  it('is a prompt-input slot, partial over the closed prompt ids, derived from the manifest when absent', () => {
    const meta = WORDING_SLOTS.find((m) => m.id === 'campBlock');
    expect(meta).toMatchObject({ kind: 'byKey', partial: true, promptInput: true, ifAbsent: 'derived' });
  });
  it('accepts a subset of its prompt ids and refuses an id outside the list (strict), and reads an unknown id away (tolerant)', () => {
    expect(checkWording(wordingOf({ campBlock: { 'graph-query': '- block' } }), facts)).toEqual([]);
    expect(checkWording(wordingOf({ campBlock: { 'no-such-prompt': 'x' } }), facts).length).toBeGreaterThan(0);
    const r = readWording(wordingOf({ campBlock: { 'graph-query': '- block', 'no-such-prompt': 'x' } }), facts);
    expect(r.slots.campBlock).toEqual({ 'graph-query': '- block' });
    expect(r.warnings).toHaveLength(1);
  });
});

describe('slots a prompt may read (t/2744#9)', () => {
  it('every promptInput byKey slot holds text, so the two renderers cannot print it differently', () => {
    for (const s of WORDING_SLOTS.filter((m) => m.promptInput && m.kind === 'byKey')) expect(s.value ?? 'text', s.id).toBe('text');
  });
});

describe('the campWorldview slot (t/2912)', () => {
  const wordingOf = (slots: Record<string, unknown>) => ({ wordingFormat: 1, slots });
  const ok = { builder: 'a', steward: 'b', witness: 'c' };
  it('is a prompt-input byKey slot over the manifest camps, derived from the manifest when absent', () => {
    expect(WORDING_SLOTS.find((m) => m.id === 'campWorldview')).toMatchObject({ kind: 'byKey', keys: 'camps', promptInput: true, ifAbsent: 'derived' });
    expect(WORDING_SLOTS.find((m) => m.id === 'campWorldview')).not.toHaveProperty('partial');
  });
  it('strict check: exactly the camp keys, text within the limit', () => {
    expect(checkWording(wordingOf({ campWorldview: ok }), facts)).toEqual([]);
    expect(checkWording(wordingOf({ campWorldview: { builder: 'a' } }), facts)[0].message).toMatch(/camp keys/);
    expect(checkWording(wordingOf({ campWorldview: { ...ok, builder: 'x'.repeat(WORDING_LIMITS.campWorldview.text + 1) } }), facts).length).toBeGreaterThan(0);
  });
  it('tolerant read: a missing or wrong-keyed slot is absent with one warning', () => {
    const r = readWording(wordingOf({ campWorldview: { builder: 'a' } }), facts);
    expect(r.slots.campWorldview).toBeUndefined();
    expect(r.warnings).toHaveLength(1);
    expect(readWording(wordingOf({}), facts).slots.campWorldview).toBeUndefined();
  });
  it('a fixture pack carries its own phrases, and the AI values are the text of the bdi-decomposition message as it stood on 2026-12-22', () => {
    expect(Object.keys((wordingA().slots.campWorldview as object)).sort()).toEqual(['builder', 'steward', 'witness']);
    // pinned as literals: ai-usages.json stops carrying this text once its message reads {{camps.worldviews}} (t/2756)
    expect(BUILTIN_AI_CAMP_WORLDVIEW).toEqual({
      accelerationist: 'capability growth, scaling, transformative upside',
      safetyist: 'alignment, catastrophic/existential risk, deployment caution',
      skeptic: 'immediate harms, institutional capture, labor/bias, accountability',
    });
    expect(checkWording(wordingOf({ campWorldview: BUILTIN_AI_CAMP_WORLDVIEW }), { campKeys: Object.keys(BUILTIN_AI_CAMP_WORLDVIEW), prefixes: [] })).toEqual([]);
  });
});

describe('compatNames answers only own keys', () => {
  it('an inherited name is not a record id, on the whole and the page context', () => {
    const page = createPageTopicContext('ai-policy', toPublicTopic(BUILTIN_AI_CONTEXT));
    for (const bad of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect(BUILTIN_AI_CONTEXT.compatNames(bad as never), bad).toBeUndefined();
      expect(page.compatNames(bad as never), bad).toBeUndefined();
    }
  });
});

describe('the perspectiveProfiles slot (t/2758 b)', () => {
  const profile = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    summary: 'They want the work to go faster.', howTheyArgueLine: 'By pointing at what slowness costs.', whoTheyAre: 'Builders.', whatTheyCareAbout: 'Progress.',
    howTheyArgue: 'With examples.', howTheyMightPutIt: 'Why wait?', popoverSummary: 'Builders.', honesty: 'A sketch, not a person.',
    whatTheyWillNotDo: ['a', 'b', 'c', 'd'], whereTheyCanShift: ['x', 'y', 'z'], ...over,
  });
  const allCamps = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ builder: profile(over), steward: profile(), witness: profile() });
  const file = (profiles: unknown) => ({ wordingFormat: 1, slots: { perspectiveProfiles: profiles } });

  it('passes for every camp, and reads tolerantly as absent when a camp is missing or the list length is wrong', () => {
    expect(checkWording(file(allCamps()), facts)).toEqual([]);
    expect(checkWording(file({ builder: profile() }), facts)).not.toEqual([]);
    expect(checkWording(file(allCamps({ whatTheyWillNotDo: ['a', 'b', 'c'] })), facts)).not.toEqual([]);
    expect(readWording(file({ builder: profile() }), facts).slots.perspectiveProfiles).toBeUndefined();
  });
  it('holds the word caps (summary 40 words) and refuses an unknown profile field', () => {
    const long = Array.from({ length: 41 }, () => 'w').join(' ');
    expect(checkWording(file(allCamps({ summary: long })), facts).map((i) => i.message).join(' ')).toContain('summary is over 40 words');
    expect(checkWording(file(allCamps({ extra: 'x' })), facts)).not.toEqual([]);
  });
  it('a variant must be one the manifest declares for that camp (only checked when the facts carry variants)', () => {
    const withVariant = file({ ...allCamps(), builder: { ...profile(), variants: { fast: profile() } } });
    expect(checkWording(withVariant, facts)).toEqual([]);
    expect(checkWording(withVariant, { ...facts, variants: { builder: ['fast'], steward: [], witness: [] } })).toEqual([]);
    expect(checkWording(withVariant, { ...facts, variants: { builder: [], steward: [], witness: [] } }).map((i) => i.message).join(' ')).toContain('does not declare');
  });
});
