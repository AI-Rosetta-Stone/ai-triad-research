// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex gate p/396#130): the per-claim attribution reads two things from the taxonomy and nothing asserted either:
// the candidate ids come from EVERY camp (so a steelman can be attributed to the camp it steelmans), and the NLI gate gets the SPEAKER's own camp only.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ attributionArgs: [] as unknown[][], nliArgs: [] as unknown[][] }));
vi.mock('../argumentNetwork.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../argumentNetwork.js')>();
  return {
    ...actual,
    computeClaimTaxonomyAttribution: vi.fn((...args: unknown[]) => {
      h.attributionArgs.push(args);
      return { attributed: 0, unattributed: 0, missing_embedding: 0, novel_argument: 0, decisions: [] };
    }),
  };
});
vi.mock('./nliDirectionGate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./nliDirectionGate.js')>();
  return {
    ...actual,
    runNliDirectionGate: vi.fn((...args: unknown[]) => { h.nliArgs.push(args); return { opposingIds: new Set<string>(), counts: {} }; }),
  };
});

import { extractClaims } from './extract.js';
import type { ClaimExtractionContext } from './context.js';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';

const CLAIM_TEXT = 'Copyright holders deserve licensing fees whenever scraped novels train commercial chatbots.';
const node = (id: string) => ({ id, label: `label ${id}`, description: `description ${id}`, category: 'Beliefs' });

function ctxWith(taxonomy: unknown): ClaimExtractionContext {
  const claims = [{
    text: CLAIM_TEXT,
    bdi_category: 'intention', base_strength: 'reasoned', extraction_confidence: 0.8,
  }];
  const generateWithEvaluator = vi.fn(async (_p: string, label: string) => (
    label === 'Claim extraction' ? JSON.stringify({ claims }) : JSON.stringify({ verdict: 'entailed', explanation: 'ok', repaired_claim: null })));
  return {
    camps: BUILTIN_AI_CONTEXT,   // t/2879: seat labels come from the debate's topic
    session: {
      id: 's1', phase: 'argumentation', audience: 'general_public', transcript: [],
      topic: { final: 'Should AI labs disclose training data?' },
      argument_network: { nodes: [], edges: [] },
      commitments: { safetyist: { asserted: [], conceded: [], challenged: [] } },
      diagnostics: { overview: { claims_accepted: 0, claims_rejected: 0 }, entries: {} },
    },
    config: {}, adapter: {}, taxonomy,
    generate: vi.fn(), generateViaUsage: vi.fn(), generateWithModel: vi.fn(), generateWithEvaluator,
    resolveStageModel: () => 'test-model',
    addEntry: vi.fn(), recordDiagnostic: vi.fn(), progress: vi.fn(), warn: vi.fn(),
    incrementApiCallCount: vi.fn(),
    getKnownNodeIds: () => new Set<string>(), resolveRef: (id: string) => id, getActivatedSituations: () => [],
    entailmentRng: () => 1,
  } as unknown as ClaimExtractionContext;
}

describe('extractClaims taxonomy attribution reads (t/1967 slice 2a)', () => {
  beforeEach(() => { h.attributionArgs.length = 0; h.nliArgs.length = 0; });

  const taxonomy = {
    accelerationist: { nodes: [node('acc-beliefs-001')] },
    safetyist: { nodes: [node('saf-beliefs-001'), node('saf-beliefs-002')] },
    skeptic: { nodes: [node('skp-beliefs-001')] },
    edges: undefined, embeddings: {}, syntheticStatements: {},
  };

  it('offers the node ids of EVERY camp as attribution candidates', async () => {
    await extractClaims(ctxWith(taxonomy), CLAIM_TEXT, 'safetyist', 'e1', []);
    expect(h.attributionArgs).toHaveLength(1);
    const candidates = h.attributionArgs[0][3] as Set<string>;
    expect([...candidates].sort()).toEqual(['acc-beliefs-001', 'saf-beliefs-001', 'saf-beliefs-002', 'skp-beliefs-001']);
    expect(h.attributionArgs[0][1]).toBe('safetyist');
  });

  it('gives the NLI direction gate the speaker\'s OWN camp only', async () => {
    await extractClaims(ctxWith(taxonomy), CLAIM_TEXT, 'safetyist', 'e1', []);
    expect(h.nliArgs).toHaveLength(1);
    const nodeTextById = h.nliArgs[0][1] as Map<string, string>;
    expect([...nodeTextById.keys()].sort()).toEqual(['saf-beliefs-001', 'saf-beliefs-002']);
    expect(h.nliArgs[0][2]).toBe('safetyist');
  });

  it('a topic-shaped taxonomy gives the same reads', async () => {
    const topic = { camps: { safetyist: taxonomy.safetyist, skeptic: taxonomy.skeptic }, edges: undefined, embeddings: {}, syntheticStatements: {} };
    await extractClaims(ctxWith(topic), CLAIM_TEXT, 'safetyist', 'e1', []);
    expect([...(h.attributionArgs[0][3] as Set<string>)].sort()).toEqual(['saf-beliefs-001', 'saf-beliefs-002', 'skp-beliefs-001']);
    expect([...(h.nliArgs[0][1] as Map<string, string>).keys()].sort()).toEqual(['saf-beliefs-001', 'saf-beliefs-002']);
  });
});
