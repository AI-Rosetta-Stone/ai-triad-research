// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2332 (RC gate p/396#119): the one-line wiring of the evidence base is exercised, not only its parts.
import { describe, it, expect, vi } from 'vitest';
import { runSynthesisPhases } from './synthesisPhases.js';
import { SynthesisPipeline, type SynthesisContext } from './synthesisPipeline.js';
import type { SynthesisEvidenceBase } from './synthesisEvidenceBase.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const INPUT = { camps: BUILTIN_AI_CONTEXT, topic: 'AI governance', transcript: 'ACC: We need speed. SAF: We need caution.' };
const BASE: SynthesisEvidenceBase = {
  sources: [{ doc_id: 'alpha-2024', title: 'The Alpha Report on Compute', year: '2024', camps: ['safetyist'], statements: 2 }],
  verdicts: [],
  total: { sources: 1, verdicts: 0 },
};

async function firstPrompt(input: Parameters<typeof runSynthesisPhases>[0]): Promise<string> {
  const generate = vi.fn(async (_p: string, _l?: string) => '{}');
  await runSynthesisPhases(input, generate as never);
  return generate.mock.calls[0][0];
}

describe('Phase 1 evidence block wiring', () => {
  it('the Phase 1 prompt carries the block when there is a base, and is byte-identical without one', async () => {
    const withBase = await firstPrompt({ ...INPUT, evidenceBase: BASE });
    const without = await firstPrompt(INPUT);
    expect(withBase).toContain('The Alpha Report on Compute');
    expect(without).not.toContain('The Alpha Report on Compute');
    expect(await firstPrompt({ ...INPUT, evidenceBase: { sources: [], verdicts: [], total: { sources: 0, verdicts: 0 } } })).toBe(without);
  });
});

describe('SynthesisPipeline builds the base from the session', () => {
  it('lists the sources the debaters cited in the Phase 1 prompt', async () => {
    const prompts: string[] = [];
    const generate = vi.fn(async (prompt: string, label: string) => { if (/Extract/.test(label)) prompts.push(prompt); return '{}'; });
    const ctx = {
      camps: BUILTIN_AI_CONTEXT,
      session: {
        id: 'd1', topic: { final: 'Should AI agents get legal personhood?' },
        transcript: [{ id: 'e1', type: 'statement', speaker: 'safetyist', content: 'x', taxonomy_refs: [], timestamp: '2026-12-16T00:00:00.000Z' }],
        diagnostics: { enabled: true, overview: {}, entries: { e1: { stage_diagnostics: [{ stage: 'evidence', work_product: { evidence_utilization: { cited_docs: [{ doc_id: 'alpha-2024', title: 'The Alpha Report on Compute' }] } } }] } } },
      },
      config: { model: 'm' }, taxonomy: { policyRegistry: [] }, generate, generateWithEvaluator: vi.fn(),
      addEntry: vi.fn((e) => ({ ...e, id: 'c1', timestamp: 't' })),
      adapter: {}, recordDiagnostic: vi.fn(), progress: vi.fn(), warn: vi.fn(), checkAborted: vi.fn(),
    } as unknown as SynthesisContext;
    await new SynthesisPipeline(ctx).runSynthesis();
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts[0]).toContain('The Alpha Report on Compute');
  });
});
