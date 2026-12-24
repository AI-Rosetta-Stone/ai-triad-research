// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex p/396#135): the loops that read every camp through the accessors had bodies no test
// checked. One two-camp taxonomy (camp "a" then camp "b", declared in that order), and each consumer's OUTPUT must hold a
// node from each camp, in declared order.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { runGapInjection, computeResponsiveGap, runTaxonomyGapAnalysisPass } from './claimExtractionPipeline/gapAndDrift.js';
import type { ClaimExtractionContext } from './claimExtractionPipeline/context.js';
import { SynthesisPipeline, type SynthesisContext } from './synthesisPipeline.js';
import { setGlobalRecorder, clearGlobalRecorder, type FlightRecorder } from '../flight-recorder/index.js';

// 'prior exchanges' in the descriptions: the gap query carries the empty-transcript text, and lexical relevance needs the overlap.
const node = (id: string, label: string, description = `${label} description`) => ({ id, label, description, category: 'Beliefs' });
const taxonomy = {
  camps: {
    a: { nodes: [node('a-beliefs-001', 'Alpha wealth', 'prior exchanges'), node('a-beliefs-002', 'Alpha growth', 'alpha growth')] },
    b: { nodes: [node('b-beliefs-001', 'Bravo wealth', 'prior exchanges')] },
  },
  situations: { nodes: [] },
  embeddings: {},
  policyRegistry: [],
};

afterEach(() => clearGlobalRecorder());

describe('gapAndDrift reads every camp in declared order (t/1967)', () => {
  it('runGapInjection: the prompt lists camp a nodes, then camp b, each tagged with its camp key', async () => {
    const prompts: string[] = [];
    const ctx = {
      taxonomy,
      camps: { id: 'two-camps', campKeys: ['a', 'b'], camps: [{ key: 'a', label: 'A', prefix: 'a' }, { key: 'b', label: 'B', prefix: 'b' }] },
      session: { id: 'd1', topic: { final: 'topic' }, transcript: [], context_summaries: [] },
      config: { model: 'm' },
      progress: vi.fn(), incrementApiCallCount: vi.fn(), warn: vi.fn(), recordDiagnostic: vi.fn(),
      adapter: { generateText: vi.fn(async (p: string) => { prompts.push(p); return '{"gap_arguments":[]}'; }) },
    } as unknown as ClaimExtractionContext;
    await runGapInjection(ctx, 'scheduled');
    const p = prompts[0];
    const at = ['[a-beliefs-001] Alpha wealth (Beliefs) — a', '[a-beliefs-002] Alpha growth (Beliefs) — a', '[b-beliefs-001] Bravo wealth (Beliefs) — b'].map(l => p.indexOf(l));
    expect(at.every(i => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
  });

  it('computeResponsiveGap: an unengaged relevant node from each camp is returned', () => {
    const ctx = {
      taxonomy,
      camps: { id: 'two-camps', campKeys: ['a', 'b'], camps: [{ key: 'a', label: 'A', prefix: 'a' }, { key: 'b', label: 'B', prefix: 'b' }] },
      session: { id: 'd1', topic: { final: 'alpha bravo wealth' }, transcript: [], argument_network: { nodes: [] }, context_summaries: [] },
      config: { maxGapInjections: 5, gapCheckInterval: 1 },
    } as unknown as ClaimExtractionContext;
    const out = computeResponsiveGap(ctx, 3, 0, 0);
    const ids = out.map(n => n.id);
    expect(ids).toContain('a-beliefs-001');
    expect(ids).toContain('b-beliefs-001');
    expect(ids).not.toContain('a-beliefs-002');
  });

  it('runTaxonomyGapAnalysisPass: the analysis is built over both camps, keyed by camp', () => {
    const ctx = {
      taxonomy,
      camps: { id: 'two-camps', campKeys: ['a', 'b'], camps: [{ key: 'a', label: 'A', prefix: 'a' }, { key: 'b', label: 'B', prefix: 'b' }] },
      session: { id: 'd1', topic: { final: 't' }, transcript: [], argument_network: { nodes: [] } },
      contextManifests: [],
      warn: vi.fn(),
    } as unknown as ClaimExtractionContext;
    runTaxonomyGapAnalysisPass(ctx);
    const cov = (ctx.session as { taxonomy_gap_analysis?: { pov_coverage?: Record<string, { total_nodes?: number }> } }).taxonomy_gap_analysis?.pov_coverage;
    expect(cov && Object.keys(cov)).toEqual(['a', 'b']);
    expect(cov?.a.total_nodes).toBe(2);
    expect(cov?.b.total_nodes).toBe(1);
  });
});

describe('synthesisPipeline reads every camp in declared order (t/1967)', () => {
  function pipeline(prompts: string[], transcript: unknown[], reply: string) {
    setGlobalRecorder({ record: vi.fn() } as unknown as FlightRecorder);
    const ctx = {
      session: { id: 'd1', topic: { final: 'topic' }, transcript },
      config: { model: 'm' },
      taxonomy,
      camps: { id: 'two-camps', campKeys: ['a', 'b'], camps: [{ key: 'a', label: 'A', prefix: 'a' }, { key: 'b', label: 'B', prefix: 'b' }] },
      generate: vi.fn(async (p: string) => { prompts.push(p); return reply; }),
      addEntry: vi.fn(), adapter: {}, recordDiagnostic: vi.fn(), progress: vi.fn(), warn: vi.fn(), checkAborted: vi.fn(),
    } as unknown as SynthesisContext;
    return new SynthesisPipeline(ctx);
  }

  it('runMissingArgumentsPass: the prompt lists camp a nodes, then camp b, each tagged with its camp key', async () => {
    const prompts: string[] = [];
    await pipeline(prompts, [{ type: 'concluding', content: 'The debate concluded.' }], '{"missing_arguments":[]}').runMissingArgumentsPass();
    const p = prompts[0];
    const at = ['[a-beliefs-001] Alpha wealth (Beliefs) — a', '[a-beliefs-002] Alpha growth (Beliefs) — a', '[b-beliefs-001] Bravo wealth (Beliefs) — b'].map(l => p.indexOf(l));
    expect(at.every(i => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
  });

  it('runTaxonomyRefinementPass: referenced nodes from both camps reach the prompt with their camp key', async () => {
    const prompts: string[] = [];
    const transcript = [
      { type: 'concluding', content: 'The debate concluded.' },
      { type: 'opening', speaker: 'a', content: 'x', taxonomy_refs: [{ node_id: 'a-beliefs-001' }, { node_id: 'b-beliefs-001' }] },
    ];
    await pipeline(prompts, transcript, '{"taxonomy_suggestions":[]}').runTaxonomyRefinementPass();
    const p = prompts[0];
    expect(p).toContain('Alpha wealth');
    expect(p).toContain('Bravo wealth');
    expect(p).not.toContain('Alpha growth');
    expect(p.indexOf('a-beliefs-001')).toBeLessThan(p.indexOf('b-beliefs-001'));
  });
});
