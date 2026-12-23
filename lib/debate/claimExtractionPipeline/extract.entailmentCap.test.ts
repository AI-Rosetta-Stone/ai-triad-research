// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { extractClaims } from './extract.js';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import type { ClaimExtractionContext } from './context.js';

// t/1106: the entailment post-pass runs at most one 'Entailment check' per extracted entry.
describe('extractClaims entailment cap', () => {
  it('makes exactly one Entailment check call when every one of six claims is sampled (rng 0)', async () => {
    const texts = [
      'Copyright holders deserve licensing fees whenever scraped novels train commercial chatbots.',
      'Benchmark contamination audits expose inflated leaderboard results across several vendors.',
      'Privacy regulators need dataset inspection rights covering medical records harvested online.',
      'Synthetic corpora should carry watermark labels so downstream developers avoid recursive collapse.',
      'Compute governance reporting thresholds ought to track accelerator clusters exceeding exaflop budgets.',
      'Open provenance registries let journalists trace disputed photographs back to origin websites.',
    ];
    const claims = texts.map(text => ({
      text,
      bdi_category: 'intention',
      base_strength: 'reasoned',
      extraction_confidence: 0.8,
    }));
    const labels: string[] = [];
    const generateWithEvaluator = vi.fn(async (_prompt: string, label: string) => {
      labels.push(label);
      return label === 'Claim extraction'
        ? JSON.stringify({ claims })
        : JSON.stringify({ verdict: 'entailed', explanation: 'ok', repaired_claim: null });
    });
    const ctx = {
      camps: BUILTIN_AI_CONTEXT,   // t/2879: seat labels come from the debate's topic
      session: {
        id: 's1', phase: 'argumentation', audience: 'general_public', transcript: [],
        topic: { final: 'Should AI labs disclose training data?' },
        argument_network: { nodes: [], edges: [] },
        commitments: { safetyist: { asserted: [], conceded: [], challenged: [] } },
        diagnostics: { overview: { claims_accepted: 0, claims_rejected: 0 }, entries: {} },
      },
      config: {}, adapter: {}, taxonomy: { accelerationist: { nodes: [] }, safetyist: { nodes: [] }, skeptic: { nodes: [] }, edges: undefined, embeddings: {}, syntheticStatements: {} }, contextManifests: [],
      generate: vi.fn(), generateViaUsage: vi.fn(), generateWithModel: vi.fn(), generateWithEvaluator,
      resolveStageModel: () => 'test-model',
      addEntry: vi.fn(), recordDiagnostic: vi.fn(), progress: vi.fn(), warn: vi.fn(),
      incrementApiCallCount: vi.fn(),
      getKnownNodeIds: () => new Set<string>(), resolveRef: (id: string) => id, getActivatedSituations: () => [],
      entailmentRng: () => 0,
    } as unknown as ClaimExtractionContext;

    await extractClaims(ctx, claims.map(c => c.text).join(' '), 'safetyist', 'e1', []);


    expect((ctx.session as unknown as { argument_network: { nodes: unknown[] } }).argument_network.nodes.length).toBeGreaterThan(1); // guards against a vacuous pass: several claims accepted
    expect(labels.filter(l => l === 'Claim extraction')).toHaveLength(1);
    expect(labels.filter(l => l === 'Entailment check')).toHaveLength(1);
  });
});
