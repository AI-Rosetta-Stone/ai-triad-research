// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Quality #6894 (p/132#344): pins for the survivors that need a topic of FOUR camps or a prefix that is not the built-in one: nothing in the *In functions
// may cap the camp list at the built-in three, fall back to the built-in context, or match a camp prefix anywhere but at the start of an id.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';
import { computeDivergenceIn } from './interpretationDivergence.js';
import { enrichDraftWithBDIIn, type DraftSituationNode } from './cruxTaxonomyFeedback.js';
import { computeCrossPovUpdatesIn } from './confidenceEvolution.js';
import { sanitizeNodeIdsIn } from './nodeIdUtils.js';
import type { ArgumentNetworkNode } from './types.js';
import type { PovNode } from './taxonomyTypes.js';

const KEYS = ['ka', 'kb', 'kc', 'kd'];
const PREFIXES = ['pa', 'pb', 'pc', 'pd'];

/** A topic of four camps, other keys and prefixes than the built-in three. */
function fourCampTopic() {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const camp = m.camps[0];
  m.camps = KEYS.map((k, i) => ({ ...camp, key: k, prefix: PREFIXES[i], label: k.toUpperCase(), shortLabel: k, taxonomyFile: `${k}.json`, persona: `personas/${k}.soul.json`, color: `#11223${i}` })) as unknown as TopicManifest['camps'];
  return createTopicContext(m, { packRoot: '<four-camp-test>' });
}

describe('computeDivergenceIn with four camps', () => {
  const d = (x: number[], y: number[]) => 1 - (x.reduce((s, q, i) => s + q * y[i], 0) / (Math.hypot(...x) * Math.hypot(...y)));
  const e = { ka: [1, 0, 0, 0], kb: [0, 1, 0, 0], kc: [1, 1, 0, 0], kd: [0, 0, 1, 1] };
  it('averages ALL six pairs of the four camps, so neither the camp list nor the inner loop is capped at three', () => {
    const pairs = [['ka', 'kb'], ['ka', 'kc'], ['ka', 'kd'], ['kb', 'kc'], ['kb', 'kd'], ['kc', 'kd']] as const;
    const expected = pairs.reduce((s, [a, b]) => s + d(e[a], e[b]), 0) / 6;
    expect(computeDivergenceIn(fourCampTopic(), e)).toBeCloseTo(expected, 12);
  });
  it('the fourth camp alone moves the result', () => {
    const base = computeDivergenceIn(fourCampTopic(), e);
    const moved = computeDivergenceIn(fourCampTopic(), { ...e, kd: [1, 1, 0, 0.01] });
    expect(moved).not.toBeCloseTo(base, 6);
  });
});

describe('enrichDraftWithBDIIn with four camps', () => {
  const bdi = (t: string) => ({ belief: `${t} b`, desire: `${t} d`, intention: `${t} i`, summary: `${t} s` });
  const draft = (): DraftSituationNode => ({ label: 'L', description: 'D', disagreement_type: 'values', related_taxonomy_nodes: [], occurrence_count: 3 } as never);
  afterEach(() => clearGlobalRecorder());
  it('stores the interpretations of all four camps, in order', async () => {
    const d = draft();
    const reply = JSON.stringify(Object.fromEntries(KEYS.map(k => [k, bdi(k)])));
    expect(await enrichDraftWithBDIIn(fourCampTopic(), d, 'c1', async () => reply)).toBe(true);
    expect(Object.keys(d.interpretations as object)).toEqual(KEYS);
  });
  it('validates the FOURTH camp too: an invalid fourth interpretation is a violation naming it', async () => {
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    const reply = JSON.stringify({ ka: bdi('a'), kb: bdi('b'), kc: bdi('c'), kd: { belief: '', desire: 'x', intention: 'y' } });
    expect(await enrichDraftWithBDIIn(fourCampTopic(), draft(), 'c2', async () => reply)).toBe(false);
    expect(record.mock.calls[0][0].data.error).toBe('BDI violation for kd: belief: blank or sentinel');
  });
});

describe('computeCrossPovUpdatesIn matches a camp prefix only at the start of the id', () => {
  const claim = (id: string, speaker: string, ref: string): ArgumentNetworkNode => ({
    id, text: `Claim ${id}`, speaker: speaker as never, source_entry_id: 'e1', taxonomy_refs: [ref], turn_number: 1, computed_strength: 0.5,
    claim_taxonomy_attribution: { primary_ref: ref, attribution_confidence: 0.8 },
  });
  const belief = (id: string): PovNode => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [], confidence: 0.6 } as PovNode);
  const run = (id: string, citer: string) => computeCrossPovUpdatesIn(fourCampTopic(), [claim('c1', citer, id)], new Map([[id, belief(id)]]), new Map([[id, 0.6]]), 'd1',
    Object.fromEntries(KEYS.map(k => [k, k])));
  it('pb-beliefs-001 cited by another camp counts; x-pb-beliefs-001 (the prefix in the middle) does not', () => {
    expect(run('pb-beliefs-001', 'ka')).toHaveLength(1);
    expect(run('x-pb-beliefs-001', 'ka')).toEqual([]);
    expect(run('pb-beliefs-001', 'kb')).toEqual([]); // its own camp
  });
});

describe('sanitizeNodeIdsIn follows the context', () => {
  it('a hallucinated sit-<prefix>-NNN id of a non-AI topic is corrected through the topic\'s own prefixes, not only by the numeric suffix', () => {
    // Two known ids end in -040, so the numeric-suffix fallback cannot answer: only the topic's prefix strip can.
    const known = new Set(['pb-040', 'zz-040']);
    const r = sanitizeNodeIdsIn(fourCampTopic(), ['sit-pb-040'], known);
    expect(r.sanitized).toEqual(['pb-040']);
    expect(r.corrections).toEqual([{ from: 'sit-pb-040', to: 'pb-040' }]);
    expect(r.removed).toEqual([]);
  });
});
