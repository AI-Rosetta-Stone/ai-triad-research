// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1547: the renderer's opening pipeline input never carried `registry`, so resolveBriefMaxTokens fell back to the opus/fable substring check and a
// Gemini thinking model (gemini-4-hydrogen, thinks_by_default) ran at the provider's 16,384 default, which its thinking exhausted (the brief
// truncated at the output limit). This captures the REAL `registry` clarificationSlice.ts puts on the input and resolves the budget with the lib's own
// function, so deleting the wiring fails here (the seam), not only in the lib test.
// Harness FIRST so its hoisted mocks register before the store.
import { describe, it, expect, vi } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { runOpeningPipelineWithRepair, assembleOpeningPipelineResult, getOpeningRepairHints } from '@lib/debate/turnPipeline';
import { resolveBriefMaxTokens } from '@lib/debate/turnPipeline/opening';
import type { ModelRegistry } from '@lib/ai-client/registry';
import aiModelsRegistry from '../../../../../../ai-models.json';

const LONG = 'This is a sufficiently long opening statement that clears the 50-character minimum guard.';
const bundled = aiModelsRegistry as unknown as ModelRegistry;

function run(model: string): Promise<void> {
  const session = makeSession({ active_povers: ['skeptic'], phase: 'opening', speaker_models: { skeptic: model } });
  useDebateStore.setState({
    activeDebate: session as unknown as ReturnType<typeof useDebateStore.getState>['activeDebate'],
    activeDebateId: session.id,
    initialCrossRespondRounds: 0,
  });
  mockApi.generateText.mockResolvedValue({ text: '{}' });
  vi.mocked(getOpeningRepairHints).mockReturnValue([]);
  vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue({
    stage_diagnostics: [], total_time_ms: 1, topicAlignmentResult: null, qualityGateResult: null,
  } as never);
  vi.mocked(assembleOpeningPipelineResult).mockReturnValue({ statement: LONG, taxonomyRefs: [], meta: { policy_refs: [] } } as never);
  return useDebateStore.getState().runOpeningStatements();
}

const captured = () => vi.mocked(runOpeningPipelineWithRepair).mock.calls[0][0] as { registry?: ModelRegistry; model: string };

describe('runOpeningStatements — registry on the opening input (t/1547)', () => {
  it('passes the bundled registry, so a thinks_by_default model gets the 32,000 brief and stage budget', async () => {
    const entry = bundled.models.find(m => m.id === 'gemini-4-hydrogen');
    expect(entry?.thinks_by_default).toBe(true); // sanity: the model in the dumps thinks by default
    await run('gemini-4-hydrogen');
    expect(captured().registry).toBe(bundled);
    expect(resolveBriefMaxTokens(captured().model, captured().registry)).toBe(32_000);
  });

  it('a model that does not think by default keeps the default budget (undefined)', async () => {
    const plain = bundled.models.find(m => m.thinks_by_default !== true && !m.id.includes('opus') && !m.id.includes('fable'));
    expect(plain).toBeTruthy();
    await run(plain!.id);
    expect(resolveBriefMaxTokens(captured().model, captured().registry)).toBeUndefined();
  });
});
