// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex gate p/396#130): the anchoring pass reads each POV's own camp through speakerCampNodes. Only that camp's Beliefs nodes are
// anchored; a POV the taxonomy has no camp for is an error (it used to be an empty list); a camp with no Beliefs is skipped.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ anchoringCalls: [] as unknown[][], embedFor: [] as string[] }));
vi.mock('../doctrinalAnchoring.js', () => ({
  embedDoctrinalBoundaries: vi.fn(async (boundaries: Record<string, string[]>) => {
    h.embedFor = Object.keys(boundaries);
    return Object.fromEntries(Object.keys(boundaries).map(pov => [pov, { vectors: [[1, 0]], isRejection: [false] }]));
  }),
  computeDoctrinalAnchoring: vi.fn((...args: unknown[]) => { h.anchoringCalls.push(args); return []; }),
  checkThresholdAnomalies: vi.fn(() => null),
}));
vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));

import { setupDoctrinalAnchoring } from './doctrinal.js';
import { ActionableError } from '../errors.js';
import type { DebateEngineInternals } from './internals.js';

const node = (id: string, category: string) => ({ id, label: id, category });
const camp = (...nodes: ReturnType<typeof node>[]) => ({ nodes });

function engineFor(pov: string, taxonomy: unknown): DebateEngineInternals {
  return {
    adapter: { computeQueryEmbedding: async () => ({ vector: [1, 0] }) },
    config: { activePovers: [pov] },
    getSoulForSpeaker: () => ({ pov, boundaries: { hardcoded: ['No x.'], softcoded: [] } }),
    taxonomy,
    session: { id: 'd1' },
    _boundaryEmbeddings: undefined,
  } as unknown as DebateEngineInternals;
}

describe('setupDoctrinalAnchoring reads the POV\'s own camp (t/1967 slice 2a)', () => {
  beforeEach(() => { h.anchoringCalls.length = 0; h.embedFor = []; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

  const taxonomy = {
    accelerationist: camp(node('acc-beliefs-001', 'Beliefs')),
    safetyist: camp(node('saf-beliefs-001', 'Beliefs'), node('saf-desires-001', 'Desires'), node('saf-beliefs-002', 'Beliefs')),
    skeptic: camp(node('skp-desires-001', 'Desires')),
    embeddings: {},
  };

  it('anchors only the Beliefs nodes of that POV\'s camp', async () => {
    await setupDoctrinalAnchoring(engineFor('safetyist', taxonomy));
    expect(h.anchoringCalls).toHaveLength(1);
    const beliefs = h.anchoringCalls[0][0] as { id: string }[];
    expect(beliefs.map(n => n.id)).toEqual(['saf-beliefs-001', 'saf-beliefs-002']);
  });

  it('a camp with no Beliefs nodes is skipped without an anchoring call', async () => {
    await setupDoctrinalAnchoring(engineFor('skeptic', taxonomy));
    expect(h.embedFor).toEqual(['skeptic']);
    expect(h.anchoringCalls).toHaveLength(0);
  });

  it('a POV the taxonomy has no camp for throws an ActionableError instead of silently anchoring nothing', async () => {
    await expect(setupDoctrinalAnchoring(engineFor('moderator', taxonomy))).rejects.toBeInstanceOf(ActionableError);
  });
});
