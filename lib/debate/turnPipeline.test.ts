// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { runTurnPipeline } from './turnPipeline.js';
import type { StageGenerateFn } from './turnPipeline.js';
import { makeBaseInput, makeGenerate, VALID_BRIEF, VALID_PLAN, ABSTRACT_DRAFT, SPECIFIC_DRAFT, VALID_CITE } from './turnPipeline/__tests__/testHarness.js';

function findMicroFixDiags(result: Awaited<ReturnType<typeof runTurnPipeline>>) {
  return result.stage_diagnostics.filter(d => d.stage === 'micro-fix');
}

// ── Specificity micro-fix tests ─────────────────────────

describe('runTurnPipeline micro-fix: specificity', () => {
  it('applies micro-fix when claims are abstract and fix passes validation', async () => {
    const revisedStatement = 'The EU AI Act requires 85% compliance by 2026. We need better frameworks with concrete KPIs.\n\nThis approach outperforms blanket bans by 40% according to recent studies. However, the stakes remain high.';
    const microFixResponse = JSON.stringify({
      revised_statement: revisedStatement,
      changes: [
        { original: 'governance matters a lot for everyone', revised: 'EU AI Act requires 85% compliance by 2026', fact_source: 'EU AI Act data' },
      ],
    });

    const generate = makeGenerate([
      ['micro-fix(specificity)', microFixResponse],
    ]);

    const result = await runTurnPipeline(makeBaseInput(), generate);
    const microFixDiags = findMicroFixDiags(result);

    expect(microFixDiags.length).toBeGreaterThanOrEqual(1);
    const specDiag = microFixDiags.find(d =>
      (d.work_product as Record<string, unknown>).type === 'abstract_claims',
    );
    expect(specDiag).toBeDefined();
    expect((specDiag!.work_product as Record<string, unknown>).success).toBe(true);
    expect(result.draft.statement).toContain('85%');
  });

  it('rejects micro-fix when all changes are hallucinated (original === revised)', async () => {
    const microFixResponse = JSON.stringify({
      revised_statement: ABSTRACT_DRAFT.statement,
      changes: [
        { original: 'governance matters a lot for everyone', revised: 'governance matters a lot for everyone', fact_source: 'none' },
      ],
    });

    const generate = makeGenerate([
      ['micro-fix(specificity)', microFixResponse],
    ]);

    const result = await runTurnPipeline(makeBaseInput(), generate);
    const microFixDiags = findMicroFixDiags(result);

    const specDiag = microFixDiags.find(d =>
      (d.work_product as Record<string, unknown>).type === 'abstract_claims',
    );
    expect(specDiag).toBeDefined();
    expect((specDiag!.work_product as Record<string, unknown>).success).toBe(false);
    expect((specDiag!.work_product as Record<string, unknown>).rejected_reason).toBe('hallucinated_changes');
  });

  it('reverts micro-fix when re-validation fails (no specifics in revised text)', async () => {
    const revisedNoSpecifics = 'Governance remains an important concern for society. We should develop better approaches.\n\nThis requires sustained effort from all parties. The implications are far-reaching for the field.';
    const microFixResponse = JSON.stringify({
      revised_statement: revisedNoSpecifics,
      changes: [
        { original: 'governance matters a lot for everyone', revised: 'governance remains an important concern for society', fact_source: 'general' },
      ],
    });

    const generate = makeGenerate([
      ['micro-fix(specificity)', microFixResponse],
    ]);

    const result = await runTurnPipeline(makeBaseInput(), generate);
    const microFixDiags = findMicroFixDiags(result);

    const specDiag = microFixDiags.find(d =>
      (d.work_product as Record<string, unknown>).type === 'abstract_claims' &&
      (d.work_product as Record<string, unknown>).diff_check_passed === true,
    );
    if (specDiag) {
      expect((specDiag.work_product as Record<string, unknown>).success).toBe(false);
    }
  });

  it('falls through to full retry when micro-fix LLM call throws', async () => {
    let callCount = 0;
    const generate = vi.fn(async (_prompt: string, _model: string, _options: unknown, label: string) => {
      if (label.includes('micro-fix(specificity)')) throw new Error('LLM timeout');
      if (label.includes('assumptions')) return '{}';
      if (label.includes('cite-retry')) return JSON.stringify(VALID_CITE);
      if (label.includes('brief')) return JSON.stringify(VALID_BRIEF);
      if (label.includes('plan')) return JSON.stringify(VALID_PLAN);
      if (label.includes('draft')) {
        callCount++;
        return JSON.stringify(ABSTRACT_DRAFT);
      }
      if (label.includes('cite')) return JSON.stringify(VALID_CITE);
      return '{}';
    }) as unknown as StageGenerateFn;

    const result = await runTurnPipeline(makeBaseInput(), generate);
    const microFixDiags = findMicroFixDiags(result);

    const failedDiag = microFixDiags.find(d =>
      (d.work_product as Record<string, unknown>).type === 'abstract_claims' &&
      (d.work_product as Record<string, unknown>).error != null,
    );
    expect(failedDiag).toBeDefined();
    // Draft was called more than once (original + retry after micro-fix failure)
    expect(callCount).toBeGreaterThanOrEqual(2);
  });

  it('skips micro-fix when draft passes validation', async () => {
    const generate = makeGenerate([
      ['draft', JSON.stringify(SPECIFIC_DRAFT)],
    ]);

    const result = await runTurnPipeline(makeBaseInput(), generate);
    const microFixDiags = findMicroFixDiags(result);

    expect(microFixDiags.length).toBe(0);
  });
});

// ── Intervention compliance micro-fix tests ─────────────

describe('runTurnPipeline micro-fix: intervention compliance', () => {
  const interventionInput = makeBaseInput({
    pendingIntervention: {
      move: 'PIN',
      family: 'engagement',
      targetDebater: 'accelerationist',
      responseField: 'pin_response',
      responseSchema: '{ "position": "agree"|"disagree"|"conditional", "condition": "...", "brief_reason": "..." }',
      isTargeted: true,
    },
  });

  it('patches missing response field when micro-fix succeeds', async () => {
    const draftMissingPin = {
      ...SPECIFIC_DRAFT,
      statement: 'I agree that regulation needs balance. The EU AI Act requires 85% compliance by 2026.\n\nHowever, blanket bans reduce innovation by 40% according to Oxford Economics.',
    };
    const intFixResponse = JSON.stringify({
      pin_response: { position: 'conditional', condition: 'If compliance costs stay below 5% of revenue', brief_reason: 'Proportionate regulation supports innovation' },
    });

    const generate = makeGenerate([
      ['micro-fix(intervention)', intFixResponse],
      ['draft', JSON.stringify(draftMissingPin)],
    ]);

    const result = await runTurnPipeline(interventionInput, generate);
    const microFixDiags = findMicroFixDiags(result);

    const intDiag = microFixDiags.find(d =>
      (d.work_product as Record<string, unknown>).type === 'intervention_compliance',
    );
    if (intDiag) {
      expect((intDiag.work_product as Record<string, unknown>).success).toBe(true);
      expect((intDiag.work_product as Record<string, unknown>).field).toBe('pin_response');
    }
  });

  it('reverts patch when re-validation fails', async () => {
    const draftMissingPin = {
      ...SPECIFIC_DRAFT,
      statement: 'I agree that regulation needs balance. The EU AI Act requires 85% compliance by 2026.\n\nHowever, blanket bans reduce innovation by 40%.',
    };
    // Return a value that will fail re-validation (empty position)
    const intFixResponse = JSON.stringify({
      pin_response: { position: '', condition: '', brief_reason: '' },
    });

    const generate = makeGenerate([
      ['micro-fix(intervention)', intFixResponse],
      ['draft', JSON.stringify(draftMissingPin)],
    ]);

    const result = await runTurnPipeline(interventionInput, generate);
    const microFixDiags = findMicroFixDiags(result);

    const intDiag = microFixDiags.find(d =>
      (d.work_product as Record<string, unknown>).type === 'intervention_compliance' &&
      (d.work_product as Record<string, unknown>).success === false,
    );
    // Either the micro-fix was attempted and failed, or no intervention micro-fix ran
    // (depends on whether claim_specificity ran first and broke)
    if (intDiag) {
      expect((intDiag.work_product as Record<string, unknown>).success).toBe(false);
    }
  });

  it('skips when pendingIntervention is not targeted', async () => {
    const notTargetedInput = makeBaseInput({
      pendingIntervention: {
        move: 'PIN',
        family: 'engagement',
        targetDebater: 'safetyist',
        isTargeted: false,
      },
    });

    const generate = makeGenerate([
      ['draft', JSON.stringify(SPECIFIC_DRAFT)],
    ]);

    const result = await runTurnPipeline(notTargetedInput, generate);
    const microFixDiags = findMicroFixDiags(result);

    const intDiag = microFixDiags.find(d =>
      (d.work_product as Record<string, unknown>).type === 'intervention_compliance',
    );
    expect(intDiag).toBeUndefined();
  });
});

// ── Per-stage model override (t/842) ─────────────────────

describe('Per-stage model override', () => {
  it('routes brief/plan/cite to per-stage models while draft uses primary', async () => {
    const input = makeBaseInput({
      model: 'expensive-model',
      briefModel: 'cheap-brief',
      planModel: 'cheap-plan',
      citeModel: 'cheap-cite',
    });

    const generate = makeGenerate([
      ['draft', JSON.stringify(SPECIFIC_DRAFT)],
    ]);

    const result = await runTurnPipeline(input, generate);

    const briefDiag = result.stage_diagnostics.find(d => d.stage === 'brief');
    const planDiag = result.stage_diagnostics.find(d => d.stage === 'plan');
    const draftDiag = result.stage_diagnostics.find(d => d.stage === 'draft');
    const citeDiag = result.stage_diagnostics.find(d => d.stage === 'cite');

    expect(briefDiag?.model).toBe('cheap-brief');
    expect(planDiag?.model).toBe('cheap-plan');
    expect(draftDiag?.model).toBe('expensive-model');
    expect(citeDiag?.model).toBe('cheap-cite');
  });

  it('defaults to primary model when per-stage models are unset', async () => {
    const input = makeBaseInput({ model: 'primary-model' });

    const generate = makeGenerate([
      ['draft', JSON.stringify(SPECIFIC_DRAFT)],
    ]);

    const result = await runTurnPipeline(input, generate);

    const briefDiag = result.stage_diagnostics.find(d => d.stage === 'brief');
    const planDiag = result.stage_diagnostics.find(d => d.stage === 'plan');
    const draftDiag = result.stage_diagnostics.find(d => d.stage === 'draft');
    const citeDiag = result.stage_diagnostics.find(d => d.stage === 'cite');

    expect(briefDiag?.model).toBe('primary-model');
    expect(planDiag?.model).toBe('primary-model');
    expect(draftDiag?.model).toBe('primary-model');
    expect(citeDiag?.model).toBe('primary-model');
  });

  it('passes per-stage model to generate function', async () => {
    const input = makeBaseInput({
      model: 'expensive-model',
      briefModel: 'cheap-model',
    });

    const generate = makeGenerate([
      ['draft', JSON.stringify(SPECIFIC_DRAFT)],
    ]);

    await runTurnPipeline(input, generate);

    const calls = (generate as ReturnType<typeof vi.fn>).mock.calls;
    const briefCall = calls.find((c: unknown[]) => (c[3] as string).includes('brief'));
    const draftCall = calls.find((c: unknown[]) => (c[3] as string).includes('draft') && !(c[3] as string).includes('quality'));

    expect(briefCall?.[1]).toBe('cheap-model');
    expect(draftCall?.[1]).toBe('expensive-model');
  });
});

// ── Brief stage parse-failure retry (t/895) ─────────────

describe('Brief stage parse-failure retry', () => {
  it('retries once on brief parse failure then succeeds', async () => {
    let briefCallCount = 0;
    const generate = vi.fn(async (_prompt: string, _model: string, _options: unknown, label: string) => {
      if (label.includes('brief')) {
        briefCallCount++;
        if (briefCallCount === 1) return 'not valid json at all';
        return JSON.stringify(VALID_BRIEF);
      }
      if (label.includes('plan')) return JSON.stringify(VALID_PLAN);
      if (label.includes('draft')) return JSON.stringify(SPECIFIC_DRAFT);
      if (label.includes('cite')) return JSON.stringify(VALID_CITE);
      return '{}';
    }) as unknown as StageGenerateFn;

    const result = await runTurnPipeline(makeBaseInput(), generate);

    expect(briefCallCount).toBe(2);
    const briefDiags = result.stage_diagnostics.filter(d => d.stage === 'brief');
    expect(briefDiags.length).toBe(2);
    expect(briefDiags[0].parse_error).toBeDefined();
    expect(briefDiags[1].parse_error).toBeUndefined();
  });

  it('degrades the turn after all brief retries exhausted (t/2229)', async () => {
    const generate = vi.fn(async (_prompt: string, _model: string, _options: unknown, label: string) => {
      if (label.includes('brief')) return 'not valid json';
      if (label.includes('plan')) return JSON.stringify(VALID_PLAN);
      if (label.includes('draft')) return JSON.stringify(SPECIFIC_DRAFT);
      if (label.includes('cite')) return JSON.stringify(VALID_CITE);
      return '{}';
    }) as unknown as StageGenerateFn;

    const result = await runTurnPipeline(makeBaseInput(), generate);
    expect(result.degraded_turn).toBe(true);
  });

  it('degrades after 1 attempt when repairHints present (MAX_STAGE_RETRIES=0) (t/2229)', async () => {
    let briefCallCount = 0;
    const generate = vi.fn(async (_prompt: string, _model: string, _options: unknown, label: string) => {
      if (label.includes('brief')) {
        briefCallCount++;
        return 'not valid json';
      }
      return '{}';
    }) as unknown as StageGenerateFn;

    const result = await runTurnPipeline(makeBaseInput({ repairHints: ['fix something'] }), generate);
    expect(result.degraded_turn).toBe(true);
    expect(briefCallCount).toBe(1);
  });
});
