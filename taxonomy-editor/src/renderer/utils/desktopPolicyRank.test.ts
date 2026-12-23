// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2895: the desktop sends debaters the same ordered policy list as the engine, with the rank flag on and off.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildPolicyRanker } from '@lib/debate/policyRanker';

const flag = vi.hoisted(() => ({ on: false }));
vi.mock('@lib/debate/phaseTransitions', () => ({ loadProvisionalWeights: () => ({ network: { policy_rank_embedding_enabled: flag.on } }) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const registry = [
  { id: 'pol-001', action: 'license frontier training runs' },
  { id: 'pol-002', action: 'fund rural broadband' },
  { id: 'pol-003', action: 'audit hiring algorithms' },
  { id: 'pol-004', action: 'export controls on chips' },
];
const vectors: Record<string, number[]> = { 'pol-001': [0.1, 1], 'pol-002': [1, 0], 'pol-003': [0.7, 0.7], 'pol-004': [0, 1] };
const topicVector = [1, 0.1];
const query = 'export controls on chips';

const api = vi.hoisted(() => ({
  computeQueryEmbedding: vi.fn(),
  computeEmbeddings: vi.fn(),
}));
vi.mock('@bridge', () => ({ api }));

import { desktopPolicyOptions } from './desktopPolicyRank';

const debate = { id: 'd1', topic: { final: query, embedding: topicVector } } as never;

beforeEach(() => {
  api.computeEmbeddings.mockReset().mockImplementation(async (_t: string[], ids: string[]) => ({ vectors: ids.map(id => vectors[id]) }));
});

describe('desktop policy ranking matches the engine (t/2895)', () => {
  it.each([true, false])('flag %s: the same ordered list and the same recorded rank', async (on) => {
    flag.on = on;
    const manifest: { policy_ranking?: unknown } = {};
    const desktop = await desktopPolicyOptions(debate, { policyRegistry: registry, injectionManifest: manifest });
    let engineRecord: unknown;
    const engine = await buildPolicyRanker(desktop.policyQuery, {
      topicVector,
      embedQuery: async () => undefined,
      vectors: async () => Object.fromEntries(Object.entries(vectors).map(([id, vector]) => [id, { vector }])),
      onRank: r => { engineRecord = r; },
    });
    const ids = (r: typeof engine) => r(registry, 3).policies.map(p => p.id);
    expect(ids(desktop.policyRanker)).toEqual(ids(engine));
    expect(manifest.policy_ranking).toEqual(engineRecord);
    expect(manifest.policy_ranking).toMatchObject({ ranking: on ? 'embedding' : 'word_overlap' });
    expect(api.computeEmbeddings).toHaveBeenCalledTimes(on ? 1 : 0);
  });
});
