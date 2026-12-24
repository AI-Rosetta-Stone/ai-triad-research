// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3170: the synthesis is shown the policies ranked against the debate topic, as turns are, not the first ten of the registry.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder, type RecordInput } from '../flight-recorder/index.js';
import { extractPolicyContext } from './newsReport.js';
import { debatePolicyRanker, synthesisPolicyLines } from './policyRanker.js';

describe('synthesisPolicyLines (t/3170)', () => {
  // pol-tidal shares no word with the topic and is past the tenth: only the embedding rank finds it.
  const registry = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `pol-${i}`, action: 'Fund retraining programs' })),
    { id: 'pol-tidal', action: 'License marine generators' },
  ];
  const vectors = Object.fromEntries(registry.map(p => [p.id, { vector: p.id === 'pol-tidal' ? [1, 0] : [0, 1] }]));
  const topic = { final: 'Should the estuary host turbines?', embedding: [1, 0] };
  const deps = { embedQuery: async () => undefined, vectors: async () => vectors };
  const records: RecordInput[] = [];
  beforeAll(() => setGlobalRecorder({ record: (r: RecordInput) => { records.push(r); } } as unknown as FlightRecorder));
  afterAll(() => clearGlobalRecorder());

  it('gives the synthesis the same ten as a turn of the same debate, ranked by embedding', async () => {
    const turn = await debatePolicyRanker(topic, deps);
    const turnIds = turn.policyRanker(registry, 10).policies.map(p => p.id);
    const synthesis = await debatePolicyRanker(topic, deps);
    const lines = synthesisPolicyLines(registry, synthesis.policyRanker)!;
    expect(lines.map(l => l.split(':')[0])).toEqual(turnIds);
    expect(lines[0]).toBe('pol-tidal: License marine generators');
  });

  it('falls back to word overlap, with a WARN, when the vectors cannot be read', async () => {
    records.length = 0;
    const { policyRanker } = await debatePolicyRanker(topic, { ...deps, vectors: async () => { throw new Error('no vectors'); } });
    expect(synthesisPolicyLines(registry, policyRanker)![0]).toBe('pol-0: Fund retraining programs');
    expect(records.some(r => r.level === 'warn' && String(r.message).includes('word overlap'))).toBe(true);
  });

  it('is undefined with no registry', async () => {
    expect(synthesisPolicyLines([], (await debatePolicyRanker(topic, deps)).policyRanker)).toBeUndefined();
  });
});

describe('the news report policy line (t/3170)', () => {
  const line = (source_povs: string[]) => extractPolicyContext(
    { policy_implications: [{ policy_refs: ['pol-1'] }] },
    [{ id: 'pol-1', action: 'License tidal turbines', source_povs }],
  ).split('\n')[1];

  it('names whose taxonomy mentions it, leaving out situations', () => {
    expect(line(['situations', 'skeptic'])).toBe('- License tidal turbines (pol-1, mentioned in the taxonomy of: skeptic)');
  });

  it('keeps only the id when no camp mentions it', () => {
    expect(line(['situations'])).toBe('- License tidal turbines (pol-1)');
  });
});
