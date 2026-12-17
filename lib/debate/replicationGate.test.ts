// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Tests for the replication gate + metric distribution primitives (t/1668, R-1).
 * A regression trigger may fire on a fixed config only after n ≥ 10 clean-tree
 * replications; the metric is reported as a distribution (median + spread), never
 * a single draw.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
const mockRecord = vi.fn();
vi.mock('../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: mockRecord }),
}));

afterEach(() => {
  vi.clearAllMocks();
});

import {
  REPLICATION_GATE_MIN_N,
  fixedConfigKey,
  medianSorted,
  quantileSorted,
  computeDistribution,
  replicationSet,
  revisionCountsTowardN,
  LEGACY_ABSENT_REVISION_COUNTS,
  LEGACY_NOT_PINNED_NOTE,
  LEGACY_SUNSET_NOTE,
  NON_PLAIN_KEY_NOTE,
  revisionOfKey,
  configOfKey,
  legacySunset,
  evaluateReplicationGate,
  replicationGateByConfig,
  type CalibrationDataPoint,
  type MetricSelector,
} from './calibrationLogger.js';

/**
 * Build a minimal CalibrationDataPoint carrying only the fields the gate reads
 * (the provenance triple, working_tree_state, and one metric). The gate is a set
 * of pure functions over these fields, so the rest of the schema is irrelevant here.
 */
function makeEntry(opts: {
  config_revision?: string;
  prompt_version?: string;
  model?: string;
  model_pool?: string;
  model_api_id?: string;
  speaker_model_failovers?: Record<string, string>;
  failover_tracking?: 'tracked' | 'unavailable';
  working_tree_state?: 'clean' | 'dirty' | 'unknown';
  behaviour_revision?: string;
  debate_id?: string;
  metric?: number | null;
}): CalibrationDataPoint {
  return {
    config_revision: opts.config_revision ?? 'cfgA',
    prompt_version: opts.prompt_version ?? '2026-07-22.1',
    model: opts.model ?? 'modelX',
    debate_id: opts.debate_id ?? 'test-debate',
    working_tree_state: opts.working_tree_state ?? 'clean',
    crux_addressed_ratio: opts.metric === undefined ? 0.5 : opts.metric,
    ...(opts.model_pool ? { model_pool: opts.model_pool } : {}),
    ...(opts.model_api_id ? { model_api_id: opts.model_api_id } : {}),
    ...(opts.speaker_model_failovers ? { speaker_model_failovers: opts.speaker_model_failovers } : {}),
    ...(opts.failover_tracking !== undefined ? { failover_tracking: opts.failover_tracking } : {}),
    ...(opts.behaviour_revision !== undefined ? { behaviour_revision: opts.behaviour_revision } : {}),
  } as unknown as CalibrationDataPoint;
}

const metric: MetricSelector = (d) => d.crux_addressed_ratio;

describe('fixedConfigKey', () => {
  it('appends empty 4th and 5th segments when neither model_pool/model_api_id nor behaviour_revision is set (legacy rows)', () => {
    expect(fixedConfigKey(makeEntry({ config_revision: 'r1', prompt_version: 'p2', model: 'm3' })))
      .toBe('r1|p2|m3||');
  });

  it('distinguishes configs that differ in any one component', () => {
    const base = makeEntry({ config_revision: 'r1', prompt_version: 'p1', model: 'm1' });
    expect(fixedConfigKey(base)).not.toBe(fixedConfigKey(makeEntry({ config_revision: 'r2', prompt_version: 'p1', model: 'm1' })));
    expect(fixedConfigKey(base)).not.toBe(fixedConfigKey(makeEntry({ config_revision: 'r1', prompt_version: 'p2', model: 'm1' })));
    expect(fixedConfigKey(base)).not.toBe(fixedConfigKey(makeEntry({ config_revision: 'r1', prompt_version: 'p1', model: 'm2' })));
  });

  // t/4040: model pool and api id fingerprinting
  it('appends model_pool as 4th segment for multi-provider runs (t/4040)', () => {
    const entry = makeEntry({ model_pool: 'basic|claude=claude-sonnet-5:claude-sonnet-5-20251101,gemini=gemini-2.5-flash:gemini-2.5-flash-exp' });
    expect(fixedConfigKey(entry))
      .toBe('cfgA|2026-07-22.1|modelX|basic|claude=claude-sonnet-5:claude-sonnet-5-20251101,gemini=gemini-2.5-flash:gemini-2.5-flash-exp|');
  });

  it('appends model_api_id as 4th segment for single-model runs when no model_pool (t/4040)', () => {
    const entry = makeEntry({ model_api_id: 'gemini-2.5-flash:gemini-2.5-flash-exp' });
    expect(fixedConfigKey(entry))
      .toBe('cfgA|2026-07-22.1|modelX|gemini-2.5-flash:gemini-2.5-flash-exp|');
  });

  it('prefers model_pool over model_api_id when both are set (t/4040)', () => {
    const entry = makeEntry({ model_pool: 'basic|a=b:c', model_api_id: 'd:e' });
    expect(fixedConfigKey(entry)).toContain('|basic|a=b:c');
    expect(fixedConfigKey(entry)).not.toContain('|d:e');
  });

  it('two rows with identical provenance triple but different model_pool have different keys (t/4040)', () => {
    const a = makeEntry({ model_pool: 'basic|gemini=m1:m1api' });
    const b = makeEntry({ model_pool: 'basic|gemini=m2:m2api' });
    expect(fixedConfigKey(a)).not.toBe(fixedConfigKey(b));
  });
});

describe('medianSorted', () => {
  it('returns the middle element for odd length', () => {
    expect(medianSorted([1, 2, 3])).toBe(2);
  });
  it('averages the two middle elements for even length', () => {
    expect(medianSorted([1, 2, 3, 4])).toBe(2.5);
  });
  it('returns the sole element for length 1', () => {
    expect(medianSorted([7])).toBe(7);
  });
});

describe('quantileSorted (type-7 linear interpolation)', () => {
  it('returns the sole element for any q on a singleton', () => {
    expect(quantileSorted([7], 0)).toBe(7);
    expect(quantileSorted([7], 0.25)).toBe(7);
    expect(quantileSorted([7], 1)).toBe(7);
  });
  it('interpolates Q1/Q3 of [2,4,6,8]', () => {
    expect(quantileSorted([2, 4, 6, 8], 0.25)).toBeCloseTo(3.5, 10);
    expect(quantileSorted([2, 4, 6, 8], 0.75)).toBeCloseTo(6.5, 10);
  });
  it('returns the exact element when the position is integral', () => {
    expect(quantileSorted([1, 2, 3, 4, 5], 0.5)).toBe(3);
  });
});

describe('computeDistribution', () => {
  it('summarises a known even-length vector', () => {
    const d = computeDistribution([2, 4, 6, 8]);
    expect(d).not.toBeNull();
    expect(d!.n).toBe(4);
    expect(d!.median).toBe(5);
    expect(d!.iqr).toBeCloseTo(3, 10);   // 6.5 − 3.5
    expect(d!.mad).toBe(2);               // absDev from 5 = [3,1,1,3] → median 2
    expect(d!.min).toBe(2);
    expect(d!.max).toBe(8);
  });

  it('summarises a known odd-length vector', () => {
    const d = computeDistribution([5, 1, 3, 2, 4]); // unsorted input
    expect(d!.n).toBe(5);
    expect(d!.median).toBe(3);
    expect(d!.min).toBe(1);
    expect(d!.max).toBe(5);
  });

  it('yields zero spread for a single value', () => {
    const d = computeDistribution([0.42]);
    expect(d).toEqual({ n: 1, median: 0.42, iqr: 0, mad: 0, min: 0.42, max: 0.42 });
  });

  it('handles ties (all identical) as zero spread', () => {
    const d = computeDistribution([0.3, 0.3, 0.3, 0.3]);
    expect(d).toEqual({ n: 4, median: 0.3, iqr: 0, mad: 0, min: 0.3, max: 0.3 });
  });

  it('drops null/undefined/NaN before computing', () => {
    const d = computeDistribution([1, null, 2, undefined, 3, NaN]);
    expect(d!.n).toBe(3);
    expect(d!.median).toBe(2);
  });

  it('returns null when nothing finite remains (never fabricates a point)', () => {
    expect(computeDistribution([])).toBeNull();
    expect(computeDistribution([null, undefined, NaN])).toBeNull();
  });
});

describe('replicationSet', () => {
  it('includes only clean-tree runs matching the key', () => {
    const key = fixedConfigKey(makeEntry({ working_tree_state: 'clean' }));
    const entries = [
      makeEntry({ working_tree_state: 'clean' }),                       // in
      makeEntry({ working_tree_state: 'dirty' }),                       // out — dirty
      makeEntry({ working_tree_state: 'unknown' }),                     // out — unknown
      makeEntry({ working_tree_state: 'clean', model: 'other' }),       // out — different key
    ];
    const set = replicationSet(entries, key);
    expect(set.length).toBe(1);
  });

  it('excludes clean runs that have speaker_model_failovers (t/4040)', () => {
    const key = fixedConfigKey(makeEntry({ working_tree_state: 'clean' }));
    const entries = [
      makeEntry({ working_tree_state: 'clean' }),                                              // in
      makeEntry({ working_tree_state: 'clean', speaker_model_failovers: { acc: 'other' } }),  // out — failover
    ];
    const set = replicationSet(entries, key);
    expect(set.length).toBe(1);
    expect(set[0].speaker_model_failovers).toBeUndefined();
  });

  it('includes fingerprinted rows with failover_tracking: tracked (t/4040)', () => {
    const entry = makeEntry({ model_api_id: 'modelX:apiId-v1', failover_tracking: 'tracked' });
    const key = fixedConfigKey(entry);
    expect(replicationSet([entry], key).length).toBe(1);
  });

  it('excludes fingerprinted rows with failover_tracking: unavailable (t/4040)', () => {
    const entry = makeEntry({ model_api_id: 'modelX:apiId-v1', failover_tracking: 'unavailable' });
    const key = fixedConfigKey(entry);
    expect(replicationSet([entry], key).length).toBe(0);
  });

  it('WARNs and excludes fingerprinted rows with absent failover_tracking (t/4040)', () => {
    const entry = makeEntry({ model_api_id: 'modelX:apiId-v1' }); // no failover_tracking
    const key = fixedConfigKey(entry);
    expect(replicationSet([entry], key).length).toBe(0);
    expect(mockRecord).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn', component: 'replication-gate' }),
    );
  });

  it('includes legacy rows (no fingerprint) even with absent failover_tracking (t/4040)', () => {
    const entry = makeEntry({}); // no model_pool, no model_api_id, no failover_tracking
    const key = fixedConfigKey(entry); // empty 4th and 5th segments = legacy
    expect(replicationSet([entry], key).length).toBe(1);
  });

  it('excludes unfingerprinted rows with failover_tracking: unavailable (t/4040)', () => {
    // The renderer path stamps 'unavailable' when it has no failover visibility.
    // Without this check, an unfingerprinted unavailable row skips the isFingerprinted
    // branch and returns true — counted in the legacy group. Must be excluded.
    const entry = makeEntry({ failover_tracking: 'unavailable' });
    const key = fixedConfigKey(entry); // empty 4th and 5th segments (no fingerprint)
    expect(replicationSet([entry], key).length).toBe(0);
  });
});

describe('evaluateReplicationGate', () => {
  const key = fixedConfigKey(makeEntry({}));

  it('forbids firing below the threshold', () => {
    const entries = Array.from({ length: REPLICATION_GATE_MIN_N - 1 }, () => makeEntry({ metric: 0.5 }));
    const r = evaluateReplicationGate(entries, key, metric);
    expect(r.replication_count).toBe(REPLICATION_GATE_MIN_N - 1);
    expect(r.fire_permitted).toBe(false);
    expect(r.distribution!.n).toBe(REPLICATION_GATE_MIN_N - 1);
  });

  it('permits firing at exactly the threshold', () => {
    const entries = Array.from({ length: REPLICATION_GATE_MIN_N }, () => makeEntry({ metric: 0.5 }));
    const r = evaluateReplicationGate(entries, key, metric);
    expect(r.replication_count).toBe(REPLICATION_GATE_MIN_N);
    expect(r.fire_permitted).toBe(true);
  });

  it('does not count dirty/unknown runs toward n even when they would reach the threshold', () => {
    const entries = [
      ...Array.from({ length: 5 }, () => makeEntry({ working_tree_state: 'clean', metric: 0.5 })),
      ...Array.from({ length: 8 }, () => makeEntry({ working_tree_state: 'dirty', metric: 0.5 })),
    ];
    const r = evaluateReplicationGate(entries, key, metric);
    expect(r.replication_count).toBe(5);   // only the clean runs
    expect(r.fire_permitted).toBe(false);
  });

  it('gates on replication count even when the metric is all-null (distribution null)', () => {
    const entries = Array.from({ length: REPLICATION_GATE_MIN_N }, () => makeEntry({ metric: null }));
    const r = evaluateReplicationGate(entries, key, metric);
    expect(r.replication_count).toBe(REPLICATION_GATE_MIN_N);
    expect(r.fire_permitted).toBe(true);   // n gates, not metric availability
    expect(r.distribution).toBeNull();
  });

  it('does not count failover runs toward n even when they would reach the threshold (t/4040)', () => {
    const entries = [
      ...Array.from({ length: 5 }, () => makeEntry({ working_tree_state: 'clean', metric: 0.5 })),
      ...Array.from({ length: 8 }, () => makeEntry({ working_tree_state: 'clean', metric: 0.5, speaker_model_failovers: { acc: 'fallback' } })),
    ];
    const r = evaluateReplicationGate(entries, key, metric);
    expect(r.replication_count).toBe(5);
    expect(r.fire_permitted).toBe(false);
  });

  it('reports an empty gate for a config with no clean replications', () => {
    const r = evaluateReplicationGate([makeEntry({ working_tree_state: 'dirty' })], key, metric);
    expect(r.replication_count).toBe(0);
    expect(r.fire_permitted).toBe(false);
    expect(r.distribution).toBeNull();
  });
});

describe('replicationGateByConfig', () => {
  it('produces one result per distinct clean config, sorted by descending count', () => {
    const entries = [
      ...Array.from({ length: 3 }, () => makeEntry({ config_revision: 'A', metric: 0.4 })),
      ...Array.from({ length: 12 }, () => makeEntry({ config_revision: 'B', metric: 0.6 })),
      makeEntry({ config_revision: 'C', working_tree_state: 'dirty' }), // excluded — no clean run
    ];
    const gates = replicationGateByConfig(entries, metric);
    expect(gates.map(g => g.fixed_config_key)).toEqual([
      fixedConfigKey(makeEntry({ config_revision: 'B' })),
      fixedConfigKey(makeEntry({ config_revision: 'A' })),
    ]);
    expect(gates[0].replication_count).toBe(12);
    expect(gates[0].fire_permitted).toBe(true);
    expect(gates[1].replication_count).toBe(3);
    expect(gates[1].fire_permitted).toBe(false);
  });

  it('returns an empty array when there are no clean entries', () => {
    expect(replicationGateByConfig([makeEntry({ working_tree_state: 'unknown' })], metric)).toEqual([]);
  });
});

describe('behaviour_revision counts toward n only when plain (t/2389, Second Opinion C4)', () => {
  const PLAIN = 'abcdef012345';
  it('revisionCountsTowardN: a plain 12 hex counts; +dirty, +nogit, unknown and any other shape never do', () => {
    expect(revisionCountsTowardN(PLAIN)).toBe(true);
    for (const v of [`${PLAIN}+dirty`, `${PLAIN}+nogit`, 'unknown', 'dev', 'ABCDEF012345', 'abcdef01234', 'abcdef0123456', '12345678901g', ' abcdef012345']) expect(revisionCountsTowardN(v), v).toBe(false);
  });
  it('an absent revision follows the one named policy constant (legacy rows), and the constant is what this PR asks Comp-Linguist to decide', () => {
    for (const v of [undefined, null, '']) expect(revisionCountsTowardN(v as string | undefined | null)).toBe(LEGACY_ABSENT_REVISION_COUNTS);
  });
  it('replicationSet: a clean-tree row with +dirty, +nogit or unknown is OUT of the set; a plain one is IN; they are different keys, so they cannot pool by accident', () => {
    const entries = [
      makeEntry({ behaviour_revision: PLAIN }), makeEntry({ behaviour_revision: PLAIN }),
      makeEntry({ behaviour_revision: `${PLAIN}+dirty` }), makeEntry({ behaviour_revision: `${PLAIN}+nogit` }), makeEntry({ behaviour_revision: 'unknown' }),
    ];
    expect(replicationSet(entries, fixedConfigKey(entries[0]))).toHaveLength(2);
    expect(replicationSet(entries, fixedConfigKey(entries[2]))).toHaveLength(0);
    expect(replicationSet(entries, fixedConfigKey(entries[4]))).toHaveLength(0);
  });
  it('the gate does NOT fire on suffixed or unknown rows however many there are, and fires on plain ones at the threshold', () => {
    const many = (rev: string) => Array.from({ length: REPLICATION_GATE_MIN_N + 5 }, () => makeEntry({ behaviour_revision: rev }));
    for (const rev of [`${PLAIN}+dirty`, `${PLAIN}+nogit`, 'unknown']) {
      const e = many(rev);
      const r = evaluateReplicationGate(e, fixedConfigKey(e[0]), (dp) => dp.crux_addressed_ratio);
      expect(r.replication_count, rev).toBe(0); expect(r.fire_permitted, rev).toBe(false);
    }
    const ok = many(PLAIN);
    expect(evaluateReplicationGate(ok, fixedConfigKey(ok[0]), (dp) => dp.crux_addressed_ratio).fire_permitted).toBe(true);
  });
  it('replicationGateByConfig lists only configs that have a counting row', () => {
    const e = [makeEntry({ behaviour_revision: PLAIN }), makeEntry({ behaviour_revision: 'unknown', model: 'onlyUnknown' })];
    expect(replicationGateByConfig(e, (dp) => dp.crux_addressed_ratio).map((r) => r.fixed_config_key)).toEqual([fixedConfigKey(e[0])]);
  });
});

describe('legacy rows are their own, flagged population (t/2389, Comp-Linguist p/191#35)', () => {
  const PLAIN = 'abcdef012345';
  it('the decision stands: legacy rows count (LEGACY_ABSENT_REVISION_COUNTS is true) until their config sunsets them', () => {
    expect(LEGACY_ABSENT_REVISION_COUNTS).toBe(true);
  });
  it('a legacy row and a plain-revision row with every other segment equal have DIFFERENT keys and never count toward the same one', () => {
    const legacy = makeEntry({}); const plain = makeEntry({ behaviour_revision: PLAIN });
    expect(fixedConfigKey(legacy)).not.toBe(fixedConfigKey(plain));
    const entries = [legacy, legacy, plain, plain, plain];
    expect(replicationSet(entries, fixedConfigKey(legacy))).toHaveLength(2);
    expect(replicationSet(entries, fixedConfigKey(plain))).toHaveLength(3);
    const by = replicationGateByConfig(entries, (dp) => dp.crux_addressed_ratio);
    expect(by.map((r) => [r.revision, r.replication_count])).toEqual([[PLAIN, 3], ['legacy', 2]]);
  });
  it("a legacy key's result is flagged (revision 'legacy', behaviour_pinned false, the note); a plain key's result carries its hex, pinned true, and no note", () => {
    const legacy = makeEntry({}); const plain = makeEntry({ behaviour_revision: PLAIN });
    const l = evaluateReplicationGate([legacy], fixedConfigKey(legacy), (dp) => dp.crux_addressed_ratio);
    expect(l).toMatchObject({ revision: 'legacy', behaviour_pinned: false, note: LEGACY_NOT_PINNED_NOTE }); expect(LEGACY_NOT_PINNED_NOTE).toMatch(/^behaviour not pinned/);
    const p = evaluateReplicationGate([plain], fixedConfigKey(plain), (dp) => dp.crux_addressed_ratio);
    expect(p).toMatchObject({ revision: PLAIN, behaviour_pinned: true }); expect('note' in p).toBe(false);
  });
});

describe('key layout (t/2389: Comp-Linguist and Debate Engine notes)', () => {
  it('fixedConfigKey has FIVE segments with behaviour_revision LAST, and revisionOfKey / configOfKey read exactly that', () => {
    const k = fixedConfigKey(makeEntry({ config_revision: 'cfgA', prompt_version: 'pv1', model: 'm1', model_pool: 'poolP', behaviour_revision: 'abcdef012345' }));
    expect(k.split('|')).toEqual(['cfgA', 'pv1', 'm1', 'poolP', 'abcdef012345']);
    expect(revisionOfKey(k)).toBe('abcdef012345'); expect(configOfKey(k)).toBe('cfgA|pv1|m1|poolP');
    const legacy = fixedConfigKey(makeEntry({ config_revision: 'cfgA', prompt_version: 'pv1', model: 'm1' }));
    expect(legacy.split('|')).toEqual(['cfgA', 'pv1', 'm1', '', '']); expect(revisionOfKey(legacy)).toBe(''); expect(configOfKey(legacy)).toBe('cfgA|pv1|m1|');
  });
  it('a model name containing a pipe does not move the revision: it is read from the END', () => {
    const k = fixedConfigKey(makeEntry({ model: 'weird|model', behaviour_revision: 'abcdef012345' }));
    expect(revisionOfKey(k)).toBe('abcdef012345');
  });
  it('a key whose last segment is not a plain 12 hex is labelled NOT pinned (never pinned:true) and nothing counts for it', () => {
    const e = [makeEntry({ behaviour_revision: 'abcdef012345' })];
    const r = evaluateReplicationGate(e, `${configOfKey(fixedConfigKey(e[0]))}|abcdef012345+dirty`, (dp) => dp.crux_addressed_ratio);
    expect(r).toMatchObject({ revision: 'abcdef012345+dirty', behaviour_pinned: false, note: NON_PLAIN_KEY_NOTE, replication_count: 0, fire_permitted: false });
  });
});

describe('legacy sunset per config (t/2389#4, Comp-Linguist STIPULATED threshold = REPLICATION_GATE_MIN_N)', () => {
  const A = 'aaaaaaaaaaaa'; const B = 'bbbbbbbbbbbb';
  const many = (n: number, over: Parameters<typeof makeEntry>[0]) => Array.from({ length: n }, () => makeEntry(over));
  const legacyKey = (over: Parameters<typeof makeEntry>[0] = {}) => fixedConfigKey(makeEntry(over));
  const gate = (entries: CalibrationDataPoint[], key: string) => evaluateReplicationGate(entries, key, (dp) => dp.crux_addressed_ratio);

  it('10 plain rows in ONE revision plus 5 legacy rows of the same config: the legacy result is count 0, not fire_permitted, with the sunset note; the plain key still fires', () => {
    const entries = [...many(10, { behaviour_revision: A }), ...many(5, {})];
    const l = gate(entries, legacyKey());
    expect(l).toMatchObject({ replication_count: 0, fire_permitted: false, note: LEGACY_SUNSET_NOTE, revision: 'legacy', behaviour_pinned: false });
    expect(l.distribution).toBeNull();
    expect(gate(entries, legacyKey({ behaviour_revision: A }))).toMatchObject({ replication_count: 10, fire_permitted: true, behaviour_pinned: true });
    expect(replicationSet(entries, legacyKey())).toEqual([]); expect(legacySunset(entries, legacyKey())).toBe(true);
  });
  it('9 plain rows: the legacy rows still count (and say "behaviour not pinned"); the 10th row tips it', () => {
    const nine = [...many(9, { behaviour_revision: A }), ...many(5, {})];
    expect(gate(nine, legacyKey())).toMatchObject({ replication_count: 5, note: LEGACY_NOT_PINNED_NOTE }); expect(legacySunset(nine, legacyKey())).toBe(false);
    expect(gate([...nine, makeEntry({ behaviour_revision: A })], legacyKey()).replication_count).toBe(0);
  });
  it('6 plain rows in revision A and 6 in revision B (12 in total, neither key at 10): NO sunset; different revisions are different instruments and are never summed', () => {
    const entries = [...many(6, { behaviour_revision: A }), ...many(6, { behaviour_revision: B }), ...many(5, {})];
    expect(legacySunset(entries, legacyKey())).toBe(false); expect(gate(entries, legacyKey()).replication_count).toBe(5);
  });
  it('a DIFFERENT config\'s legacy rows are untouched by another config\'s plain keys', () => {
    const entries = [...many(10, { config_revision: 'cfgOther', behaviour_revision: A }), ...many(5, { config_revision: 'cfgOther' }), ...many(4, {})];
    expect(gate(entries, legacyKey({ config_revision: 'cfgOther' })).replication_count).toBe(0);
    expect(gate(entries, legacyKey()).replication_count).toBe(4); expect(legacySunset(entries, legacyKey())).toBe(false);
  });
  it('dirty, nogit and unknown rows do not feed a sunset (they never count, so they cannot retire the legacy group); only COUNTING plain rows do', () => {
    const entries = [...many(10, { behaviour_revision: `${A}+dirty` }), ...many(10, { behaviour_revision: 'unknown' }), ...many(10, { behaviour_revision: A, working_tree_state: 'dirty' }), ...many(5, {})];
    expect(legacySunset(entries, legacyKey())).toBe(false); expect(gate(entries, legacyKey()).replication_count).toBe(5);
  });
  it('replicationGateByConfig still lists the sunset legacy key, with count 0 and the note, so a reader sees WHY it vanished from the totals', () => {
    const entries = [...many(10, { behaviour_revision: A }), ...many(5, {})];
    const by = replicationGateByConfig(entries, (dp) => dp.crux_addressed_ratio);
    expect(by.map((r) => [r.revision, r.replication_count, r.note ?? null])).toEqual([[A, 10, null], ['legacy', 0, LEGACY_SUNSET_NOTE]]);
  });
});

describe('the notes a reader sees (t/2389)', () => {
  it('each note says what it means in words, and the two "not pinned" notes start with "behaviour not pinned" so a report can match on it', () => {
    expect(LEGACY_NOT_PINNED_NOTE).toBe('behaviour not pinned: legacy rows with no behaviour_revision are replications of an UNKNOWN instrument');
    expect(NON_PLAIN_KEY_NOTE).toBe('behaviour not pinned: the key carries a revision that is not a plain 12 hex, so no row counts for it');
    expect(LEGACY_SUNSET_NOTE).toBe('legacy rows sunset: a plain-revision key of this config has n >= 10');
    expect(LEGACY_SUNSET_NOTE).toContain(String(REPLICATION_GATE_MIN_N));
  });
});
