// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2064 (phase 2 slice B4, group A; gate t/1944#7): the CONTEXT-SWAP test. computeDivergenceIn, missingCampsIn, enrichDraftWithBDIIn and
// normalizeSteelmanTargetIn must FOLLOW the context they are given (other keys, another order, two camps). b4GroupACharacterisation.test.ts pins that the
// built-in AI topic behaves as before; this file proves the read is real, and that each deprecated wrapper equals its In form on the built-in context.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';
import { computeDivergence, computeDivergenceIn, missingPovs, missingCampsIn, POVS } from './interpretationDivergence.js';
import { enrichDraftWithBDI, enrichDraftWithBDIIn, type DraftSituationNode } from './cruxTaxonomyFeedback.js';
import { normalizeSteelmanTarget, normalizeSteelmanTargetIn } from './steelman.js';

/** Camps reordered and renamed: 'con' first, then 'pro', then the built-in 'skeptic' (so a camp key can match the built-in one at another position). */
function otherTopic(keys: string[] = ['con', 'pro', 'skeptic']) {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  m.camps = keys.map((k, i) => ({ ...m.camps[i], key: k, prefix: ['cn', 'pr', 'sk'][i], label: k.toUpperCase(), taxonomyFile: `${k}.json`, persona: `personas/${k}.soul.json` })) as unknown as TopicManifest['camps'];
  return createTopicContext(m, { packRoot: '<b4-test>' });
}
const twoCamps = () => otherTopic(['pro', 'con']);

describe('computeDivergenceIn follows the context', () => {
  const v = { a: [1, 0, 0], b: [0, 1, 0], c: [1, 1, 0] };
  it('uses the vectors of the topic\'s camps by key, in its declared order', () => {
    const ctx = otherTopic();
    const d = (x: number[], y: number[]) => 1 - (x.reduce((s, q, i) => s + q * y[i], 0) / (Math.hypot(...x) * Math.hypot(...y)));
    expect(computeDivergenceIn(ctx, { con: v.a, pro: v.b, skeptic: v.c })).toBe((d(v.a, v.b) + d(v.a, v.c) + d(v.b, v.c)) / 3);
  });
  it('a topic with two camps divides by its one pair, not by three; a vector for a camp the topic lacks is ignored', () => {
    const ctx = twoCamps();
    expect(computeDivergenceIn(ctx, { pro: v.a, con: v.b, skeptic: v.c })).toBe(1);
    expect(computeDivergenceIn(ctx, { pro: v.a, con: v.a })).toBe(0);
  });
  it('a topic with one camp has no pair: 0', () => {
    expect(computeDivergenceIn(otherTopic(['solo']), { solo: v.a })).toBe(0);
  });
  it('the legacy computeDivergence is the built-in context: acc, saf, skp positionally', () => {
    expect(computeDivergence(v.a, v.b, v.c)).toBe(computeDivergenceIn(BUILTIN_AI_CONTEXT, { accelerationist: v.a, safetyist: v.b, skeptic: v.c }));
  });
});

describe('missingCampsIn follows the context', () => {
  it('lists the topic\'s camps whose vector is absent or empty, in ITS order', () => {
    const ctx = otherTopic();
    expect(missingCampsIn(ctx, { con: [1] })).toEqual(['pro', 'skeptic']);
    expect(missingCampsIn(ctx, { accelerationist: [1], safetyist: [1], skeptic: [1], con: [1], pro: [1] })).toEqual([]);
    expect(missingCampsIn(twoCamps(), {})).toEqual(['pro', 'con']);
  });
  it('the legacy missingPovs and POVS are the built-in camps', () => {
    expect(missingPovs({ skeptic: [1] })).toEqual(missingCampsIn(BUILTIN_AI_CONTEXT, { skeptic: [1] }));
    expect([...POVS]).toEqual([...BUILTIN_AI_CONTEXT.campKeys]);
  });
});

describe('enrichDraftWithBDIIn follows the context', () => {
  const bdi = (t: string) => ({ belief: `${t} b`, desire: `${t} d`, intention: `${t} i`, summary: `${t} s` });
  const draft = (): DraftSituationNode => ({ label: 'L', description: 'D', disagreement_type: 'values', related_taxonomy_nodes: [], occurrence_count: 3 } as never);
  afterEach(() => clearGlobalRecorder());
  it('validates and stores the interpretations of the topic\'s camps, in its order, and names the first invalid one', async () => {
    const ctx = otherTopic();
    const d = draft();
    expect(await enrichDraftWithBDIIn(ctx, d, 'c1', async () => JSON.stringify({ con: bdi('c'), pro: bdi('p'), skeptic: bdi('s') }))).toBe(true);
    expect(Object.keys(d.interpretations as object)).toEqual(['con', 'pro', 'skeptic']);
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    expect(await enrichDraftWithBDIIn(ctx, draft(), 'c2', async () => JSON.stringify({ con: bdi('c'), pro: { belief: '', desire: 'x', intention: 'y' }, skeptic: bdi('s') }))).toBe(false);
    expect(record.mock.calls[0][0].data.error).toBe('BDI violation for pro: belief: blank or sentinel');
  });
  it('a reply keyed by the BUILT-IN camps is a violation for a topic with other camps', async () => {
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    expect(await enrichDraftWithBDIIn(twoCamps(), draft(), 'c3', async () => JSON.stringify({ accelerationist: bdi('a'), safetyist: bdi('s'), skeptic: bdi('k') }))).toBe(false);
    expect(record.mock.calls[0][0].data.error).toBe('BDI violation for pro: not-object');
  });
  it('the legacy enrichDraftWithBDI is the built-in context', async () => {
    const reply = async () => JSON.stringify({ accelerationist: bdi('a'), safetyist: bdi('s'), skeptic: bdi('k') });
    const a = draft(); const b = draft();
    expect(await enrichDraftWithBDI(a, 'x', reply)).toBe(await enrichDraftWithBDIIn(BUILTIN_AI_CONTEXT, b, 'x', reply));
    expect(a.interpretations).toEqual(b.interpretations);
  });
});

describe('normalizeSteelmanTargetIn follows the context', () => {
  it('accepts the topic\'s camp keys (any case, with the article or \'s) and rejects the built-in camps it does not have', () => {
    const ctx = otherTopic();
    expect(normalizeSteelmanTargetIn(ctx, 'the Pro', 'con')).toEqual({ target: 'pro' });
    expect(normalizeSteelmanTargetIn(ctx, "Con's", 'pro')).toEqual({ target: 'con' });
    expect(normalizeSteelmanTargetIn(ctx, 'safetyist', 'con')).toEqual({ target: null, rejected: 'not_a_camp' });
    expect(normalizeSteelmanTargetIn(ctx, 'pro', 'pro')).toEqual({ target: null, rejected: 'self_steelman' });
  });
  it('a persona name counts only when it migrates to a camp OF THIS TOPIC: cassandra is skeptic here, prometheus (accelerationist) is not a camp', () => {
    const ctx = otherTopic();
    expect(normalizeSteelmanTargetIn(ctx, 'Cassandra', 'con')).toEqual({ target: 'skeptic' });
    expect(normalizeSteelmanTargetIn(ctx, 'Prometheus', 'con')).toEqual({ target: null, rejected: 'not_a_camp' });
    expect(normalizeSteelmanTargetIn(twoCamps(), 'Cassandra', 'pro')).toEqual({ target: null, rejected: 'not_a_camp' });
  });
  it('the legacy normalizeSteelmanTarget is the built-in context', () => {
    for (const [raw, speaker] of [['Safetyist', 'skeptic'], ['sentinel', 'safetyist'], ['AN-18', 'skeptic'], [null, 'x']] as const) {
      expect(normalizeSteelmanTarget(raw, speaker)).toEqual(normalizeSteelmanTargetIn(BUILTIN_AI_CONTEXT, raw, speaker));
    }
  });
});
