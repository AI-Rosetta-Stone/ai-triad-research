// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { createPovMeta } from '../electron-shared/povMeta.js';
import { BUILTIN_AI_CONTEXT, PAGE_CONTEXT_NO_PACK_LAYOUT, PublicTopicSchema, createPageTopicContext, toPublicTopic } from './browser.js';

const form = toPublicTopic(BUILTIN_AI_CONTEXT);
const page = () => createPageTopicContext('ai-policy', form);

function code(fn: () => unknown): string | undefined {
  try { fn(); } catch (e) { return e instanceof ActionableError ? (e as { code?: string }).code : 'other'; }
  return undefined;
}

describe('public form (strict)', () => {
  it('pins the key set', () => {
    expect(Object.keys(PublicTopicSchema.shape).sort()).toEqual(['camps', 'compat', 'domainPhrase', 'intro', 'issue', 'modules', 'name', 'subtopics', 'summary']);
    expect(Object.keys(PublicTopicSchema.shape.camps.element.shape).sort()).toEqual(
      ['color', 'description', 'glyph', 'key', 'label', 'prefix', 'role', 'shortLabel', 'slot', 'variants', 'wants'],
    );
    expect(Object.keys(PublicTopicSchema.shape.camps.element.shape.variants.element.shape).sort()).toEqual(['description', 'id', 'label']);
    expect(Object.keys(PublicTopicSchema.shape.modules.shape).sort()).toEqual(['empiricalFactCheck', 'policyActions']);
  });
  it('refuses an unknown key at every level', () => {
    expect(PublicTopicSchema.safeParse({ ...form, extra: 1 }).success).toBe(false);
    expect(PublicTopicSchema.safeParse({ ...form, camps: [{ ...form.camps[0], persona: 'x.soul.json' }, ...form.camps.slice(1)] }).success).toBe(false);
    expect(PublicTopicSchema.safeParse({ ...form, modules: { ...form.modules, x: true } }).success).toBe(false);
  });
  it('accepts the projection of the built-in manifest', () => {
    expect(PublicTopicSchema.safeParse(form).success).toBe(true);
  });
  it('a page ignores an unknown key (t/2781, version skew) but cannot be built from a bad value or a bad id', () => {
    expect(() => createPageTopicContext('ai-policy', { ...form, file: 'x' })).not.toThrow();
    expect(() => createPageTopicContext('ai-policy', { ...form, name: '' })).toThrow();
    expect(code(() => createPageTopicContext('Not An Id', form))).toBe('topic_id_invalid');
  });
});

describe('page context parity with createTopicContext (built-in AI topic)', () => {
  const p = page();
  const w = BUILTIN_AI_CONTEXT;
  it('matches every non-path member', () => {
    expect(p.id).toBe(w.id);
    expect(p.name).toBe(w.name);
    expect(p.issue).toBe(w.issue);
    expect(p.domainPhrase).toBe(w.domainPhrase);
    expect(p.subtopics).toEqual(w.subtopics);
    expect(p.modules).toEqual(w.modules);
    expect(p.campKeys).toEqual(w.campKeys);
    expect(p.nodeIdPattern.source).toBe(w.nodeIdPattern.source);
    expect(p.campKeyList()).toBe(w.campKeyList());
    expect(p.campKeyList(', ')).toBe(w.campKeyList(', '));
    expect(p.hasPackLayout).toBe(false);
    expect(w.hasPackLayout).toBe(true);
  });
  it('matches every public camp field, in order', () => {
    expect(p.camps).toHaveLength(w.camps.length);
    w.camps.forEach((wc, i) => {
      const pc = p.camps[i];
      for (const k of ['key', 'prefix', 'label', 'shortLabel', 'role', 'description', 'color', 'glyph', 'cssVar', 'nodePrefix'] as const) expect(pc[k]).toEqual(wc[k]);
      expect(pc.variants.map((v) => ({ id: v.id, label: v.label, description: v.description }))).toEqual(
        wc.variants.map((v) => ({ id: v.id, label: v.label, description: v.description })),
      );
    });
  });
  it('matches the lookups and node checks', () => {
    for (const wc of w.camps) {
      expect(p.campByKey(wc.key)?.prefix).toBe(wc.prefix);
      expect(p.campByPrefix(wc.prefix)?.key).toBe(wc.key);
    }
    const ids = ['acc-beliefs-001', 'saf-desires-012', 'skp-intentions-999', 'sit-004', 'cc-001', 'acc-beliefs-1', 'zzz-beliefs-001', 'pol-001', '', 'sit-4'];
    for (const id of ids) {
      expect(p.isNodeId(id)).toBe(w.isNodeId(id));
      expect(p.nodeIdPattern.test(id)).toBe(w.nodeIdPattern.test(id));
      const a = p.campOfNodeId(id);
      const b = w.campOfNodeId(id);
      expect(typeof a === 'object' ? a.key : a).toBe(typeof b === 'object' ? b.key : b);
    }
    expect(p.campByKey('nope')).toBeUndefined();
  });
  it('the projection of the page context equals the projection of the whole one', () => {
    expect(toPublicTopic(p)).toEqual(form);
  });
});

describe('page context has no pack layout', () => {
  const p = page();
  it('every path member throws page_context_no_pack_layout and names itself', () => {
    for (const read of [() => p.manifest, () => p.packRoot, () => p.taxonomyDir, () => p.camps[0].taxonomyFile, () => p.camps[0].persona, () => p.camps[0].fileStem]) {
      expect(code(read)).toBe(PAGE_CONTEXT_NO_PACK_LAYOUT);
    }
    for (const call of [() => p.resolve('a'), () => p.taxonomyFile('b'), () => p.situationsFile(), () => p.situationsFallbackFile(), () => p.policyActionsFile(), () => p.personaFiles()]) {
      expect(code(call)).toBe(PAGE_CONTEXT_NO_PACK_LAYOUT);
    }
    expect(() => p.packRoot).toThrow(/"packRoot"/);
    expect(() => p.resolve('a')).toThrow(/"resolve\(\)"/);
    expect(() => p.camps[0].persona).toThrow(/"camp persona"/);
    const v = p.camps.find((c) => c.variants.length)?.variants[0];
    if (v) expect(code(() => v.persona)).toBe(PAGE_CONTEXT_NO_PACK_LAYOUT);
  });
  it('whole-manifest path members still work', () => {
    expect(BUILTIN_AI_CONTEXT.packRoot).toBe('<built-in>');
    expect(BUILTIN_AI_CONTEXT.taxonomyFile(BUILTIN_AI_CONTEXT.campKeys[0])).toContain('<built-in>/');
  });
  it('spread, keys, JSON and deep equality do not throw (the throwing members are non-enumerable)', () => {
    expect(() => ({ ...p })).not.toThrow();
    expect(() => ({ ...p.camps[0] })).not.toThrow();
    expect(() => JSON.stringify(p.camps)).not.toThrow();
    expect(() => JSON.stringify(p)).not.toThrow();
    expect(Object.keys(p)).not.toContain('packRoot');
    expect(Object.keys(p.camps[0])).not.toContain('persona');
    expect(p.camps).toEqual(page().camps);
    expect(JSON.parse(JSON.stringify(p.camps))[0].key).toBe(p.camps[0].key);
  });
  it('is frozen and shares no state between contexts', () => {
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.camps[0])).toBe(true);
    expect(page()).not.toBe(page());
  });
  it('resolves a missing shortLabel as the capitalised prefix', () => {
    const { shortLabel: _drop, ...rest } = form.camps[0];
    const c = createPageTopicContext('ai-policy', { ...form, camps: [rest, ...form.camps.slice(1)] });
    expect(c.camps[0].shortLabel).toBe(rest.prefix.charAt(0).toUpperCase() + rest.prefix.slice(1));
  });
  it('has the same own property names (non-enumerable included) as the whole-manifest context, a camp and a variant', () => {
    const w = BUILTIN_AI_CONTEXT;
    const names = (o: object) => Reflect.ownKeys(o).map(String).sort();
    expect(names(p)).toEqual(names(w));
    expect(names(p.camps[0])).toEqual(names(w.camps[0]));
    const wv = w.camps.find((c) => c.variants.length > 0);
    const pv = p.camps.find((c) => c.key === wv?.key);
    if (wv && pv) expect(names(pv.variants[0])).toEqual(names(wv.variants[0]));
    else throw new Error('built-in manifest has no camp with variants to compare');
  });
  it('createPovMeta works on a page context and matches the whole one', () => {
    const a = createPovMeta(p);
    const b = createPovMeta(BUILTIN_AI_CONTEXT);
    expect(a.meta).toEqual(b.meta);
    expect(a.keyFromNodeId('sit-001')).toBe('situations');
    expect(p.situationsPrefix).toBe(BUILTIN_AI_CONTEXT.situationsPrefix);
  });
});

// t/2673 follow-up: the survivors of Quality's mutation run (p/40#269) and the Tech Lead's request (p/35#610).
describe('public form: pins for the surviving mutants', () => {
  const withVariant = (c: (typeof form.camps)[number]) => ({ ...c, variants: [{ id: 'v_one', label: 'One', description: 'A variant.' }] });
  const withGlyphObject = (c: (typeof form.camps)[number]) => ({ ...c, glyph: { paths: ['M0 0 L10 10'] } });
  const withCamp0 = (c: unknown) => ({ ...form, camps: [c, ...form.camps.slice(1)] });

  it('refuses an unknown key inside a variant', () => {
    const c = withVariant(form.camps[0]);
    expect(PublicTopicSchema.safeParse(withCamp0(c)).success).toBe(true);
    const bad = { ...c, variants: [{ ...c.variants[0], persona: 'x.soul.json' }] };
    expect(PublicTopicSchema.safeParse(withCamp0(bad)).success).toBe(false);
  });
  it('refuses an unknown key inside a glyph object', () => {
    const c = withGlyphObject(form.camps[0]);
    expect(PublicTopicSchema.safeParse(withCamp0(c)).success).toBe(true);
    expect(PublicTopicSchema.safeParse(withCamp0({ ...c, glyph: { ...c.glyph, extra: 1 } })).success).toBe(false);
  });
  it('every throwing member is non-enumerable on the context, a camp and a variant, and Object.keys and JSON.stringify do not throw', () => {
    const f = withCamp0(withVariant(form.camps[0]));
    const c = createPageTopicContext('ai-policy', f);
    const enumerable = (o: object, n: string) => Object.getOwnPropertyDescriptor(o, n)?.enumerable;
    for (const n of ['manifest', 'packRoot', 'taxonomyDir', 'resolve', 'taxonomyFile', 'situationsFile', 'situationsFallbackFile', 'policyActionsFile', 'personaFiles']) {
      expect(enumerable(c, n)).toBe(false);
    }
    for (const n of ['taxonomyFile', 'persona', 'fileStem']) expect(enumerable(c.camps[0], n)).toBe(false);
    expect(enumerable(c.camps[0].variants[0], 'persona')).toBe(false);
    expect(() => Object.keys(c)).not.toThrow();
    expect(() => JSON.stringify(c)).not.toThrow();
    expect(() => JSON.stringify(c.camps[0].variants)).not.toThrow();
  });
  it('modules.policyActions: false survives the round trip, and true too', () => {
    for (const policyActions of [false, true]) {
      const f = { ...form, modules: { ...form.modules, policyActions } };
      const c = createPageTopicContext('ai-policy', f);
      expect(c.modules.policyActions).toBe(policyActions);
      expect(toPublicTopic(c).modules.policyActions).toBe(policyActions);
    }
  });
  it('empty subtopics round-trips', () => {
    const f = { ...form, subtopics: [] };
    const c = createPageTopicContext('ai-policy', f);
    expect(c.subtopics).toEqual([]);
    expect(toPublicTopic(c).subtopics).toEqual([]);
  });
});

describe('a viewpoint\'s wants line (t/3965)', () => {
  it('reaches the page for the AI topic', () => {
    expect(page().camps.map((c) => c.wants)).toEqual([
      'An AI that wants useful AI put to work quickly',
      'An AI that wants safeguards proven before AI is put to work',
      'An AI that doubts big claims about AI, hopeful or fearful, and asks for evidence',
    ]);
  });
  it('is optional: a topic without it loads and has none, never the description', () => {
    const camps = form.camps.map(({ wants: _wants, ...c }) => c);
    const bare = createPageTopicContext('ai-policy', { ...form, camps });
    expect(bare.camps.map((c) => c.wants)).toEqual([undefined, undefined, undefined]);
    expect(toPublicTopic(bare).camps.some((c) => 'wants' in c)).toBe(false);
  });
});
