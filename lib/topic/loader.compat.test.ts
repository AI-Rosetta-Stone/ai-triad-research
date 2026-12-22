// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/2823: the loader's read of `compat.campFields`: the built-in AI topic gets its compat entry as a logged fallback while its pack has none, no other topic does,
// and an unknown record id is ignored with a warning on read while the check still refuses it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_MANIFEST, parseTopicManifestResult, toPublicTopic } from './browser.js';
import { createTopicLoader } from './loader.js';
import type { TopicReader } from './reader.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const aiPack = (): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(HERE, '__fixtures__', 'ai-pack-topic.json'), 'utf8')) as Record<string, unknown>;
const readerOf = (manifest: unknown): TopicReader => ({ readText: async (p) => (p === 'topic.json' ? JSON.stringify(manifest) : null) });
async function load(manifest: unknown, fallback = BUILTIN_AI_MANIFEST) {
  const warns: string[] = [];
  const ctx = await createTopicLoader(readerOf(manifest), { packRoot: 'p', fallback, warn: (_l, m) => warns.push(m) }).load();
  return { ctx, warns };
}

describe('the built-in AI topic: compat fallback (t/2823)', () => {
  it('the AI pack as it is today has no compat entry: the loaded context answers the built-in names, with one PACK_CONTENT_FALLBACK warning', async () => {
    expect(aiPack().compat).toBeUndefined();
    const { ctx, warns } = await load(aiPack());
    expect(ctx.compatNames('summary.unmapped_concept')).toEqual({ accelerationist: 'Accelerationist Interpretation', safetyist: 'Safetyist Interpretation', skeptic: 'Skeptic Interpretation' });
    expect(ctx.compatNames('organization.pov_alignment_derived')).toEqual({ accelerationist: 'acc', safetyist: 'saf', skeptic: 'skp' });
    expect(warns.filter((w) => w.includes('PACK_CONTENT_FALLBACK kind=compat topic=ai-policy'))).toHaveLength(1);
  });
  it('the warning is once per ref for the life of the loader, not once per load; and the public form of that context carries the entry', async () => {
    const warns: string[] = [];
    let now = 0;
    const loader = createTopicLoader(readerOf(aiPack()), { packRoot: 'p', fallback: BUILTIN_AI_MANIFEST, warn: (_l, m) => warns.push(m), now: () => now, ttlMs: 10 });
    for (let i = 0; i < 5; i++) { await loader.load(); now += 100; }
    expect(warns.filter((w) => w.includes('PACK_CONTENT_FALLBACK kind=compat'))).toHaveLength(1);
    const ctx = await loader.load();
    expect(toPublicTopic(ctx).compat?.campFields['node.steelman_vulnerability']).toEqual({ accelerationist: 'from_accelerationist', safetyist: 'from_safetyist', skeptic: 'from_skeptic' });
  });
  it('a pack that carries its own compat entry is read as written, with no fallback warning', async () => {
    const own = { ...aiPack(), compat: { campFields: { 'node.steelman_vulnerability': { accelerationist: 'a_', safetyist: 's_', skeptic: 'k_' } } } };
    const { ctx, warns } = await load(own);
    expect(ctx.compatNames('node.steelman_vulnerability')).toEqual({ accelerationist: 'a_', safetyist: 's_', skeptic: 'k_' });
    expect(ctx.compatNames('summary.unmapped_concept')).toBeUndefined();
    expect(warns.filter((w) => w.includes('PACK_CONTENT_FALLBACK'))).toEqual([]);
  });
  it('another topic never receives it: a different topic id, or the same id with different camps', async () => {
    const other = { ...aiPack(), topic: { ...(aiPack().topic as object), id: 'tidal-power' } };
    expect((await load(other)).ctx.compatNames('summary.unmapped_concept')).toBeUndefined();
    const camps = (aiPack().camps as { key: string }[]).map((c, i) => (i === 0 ? { ...c, key: 'builder' } : c));
    expect((await load({ ...aiPack(), camps })).ctx.compatNames('summary.unmapped_concept')).toBeUndefined();
  });
  it('no fallback manifest passed: nothing is filled in', async () => {
    const warns: string[] = [];
    const ctx = await createTopicLoader(readerOf(aiPack()), { packRoot: 'p', warn: (_l, m) => warns.push(m) }).load();
    expect(ctx.compatNames('summary.unmapped_concept')).toBeUndefined();
    expect(warns).toEqual([]);
  });
});

describe('an unknown compat record id (t/2823)', () => {
  const withUnknown = (): Record<string, unknown> => ({ ...aiPack(), compat: { campFields: { 'summary.unmapped_concept': { accelerationist: 'A one', safetyist: 'S one', skeptic: 'K one' }, 'future.record': { accelerationist: 'x' } } } });
  it('is ignored on read with one warning, and the known record is kept', async () => {
    const { ctx, warns } = await load(withUnknown());
    expect(ctx.compatNames('summary.unmapped_concept')).toEqual({ accelerationist: 'A one', safetyist: 'S one', skeptic: 'K one' });
    expect(Object.keys((ctx.manifest.compat?.campFields ?? {}))).toEqual(['summary.unmapped_concept']);
    expect(warns.filter((w) => w.includes('future.record'))).toHaveLength(1);
  });
  it('is still refused by the check (parseTopicManifestResult)', () => {
    const r = parseTopicManifestResult(withUnknown());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]).toMatchObject({ code: 'schema_invalid', path: 'compat.campFields.future.record' });
  });
});

describe('the other compat warnings are once per ref too (t/2823 follow-ups)', () => {
  it('a dropped record id is warned once across loads, not on every minute', async () => {
    const withUnknown = { ...aiPack(), compat: { campFields: { 'future.record': { accelerationist: 'x' } } } };
    const warns: string[] = [];
    let now = 0;
    const loader = createTopicLoader(readerOf(withUnknown), { packRoot: 'p', fallback: BUILTIN_AI_MANIFEST, warn: (_l, m) => warns.push(m), now: () => now, ttlMs: 10 });
    for (let i = 0; i < 4; i++) { await loader.load(); now += 100; }
    expect(warns.filter((w) => w.includes('future.record'))).toHaveLength(1);
  });
  it('camp keys are compared as a set, in any order, and a topic id that matches with different camps is logged once and gets no fallback', async () => {
    const reordered = { ...aiPack(), camps: [...(aiPack().camps as unknown[])].reverse() };
    expect((await load(reordered)).ctx.compatNames('summary.unmapped_concept')).toBeDefined();
    const different = { ...aiPack(), camps: (aiPack().camps as { key: string }[]).map((c, i) => (i === 0 ? { ...c, key: 'builder' } : c)) };
    const warns: string[] = [];
    let now = 0;
    const loader = createTopicLoader(readerOf(different), { packRoot: 'p', fallback: BUILTIN_AI_MANIFEST, warn: (_l, m) => warns.push(m), now: () => now, ttlMs: 10 });
    for (let i = 0; i < 3; i++) { const ctx = await loader.load(); now += 100; expect(ctx.compatNames('summary.unmapped_concept')).toBeUndefined(); }
    expect(warns.filter((w) => w.includes('camps differ'))).toHaveLength(1);
  });
});
