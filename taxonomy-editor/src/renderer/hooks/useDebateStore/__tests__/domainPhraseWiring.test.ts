// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2797: the debate pipelines are given the bound topic's domain phrase, read at call time, so a non-AI topic's identity lines name its own
// domain (t/2796). Opening: run through the store harness. Turn and regeneration: the two TurnPipelineInput literals in debatePhaseSlice carry it,
// and regeneration spreads that same input (debatePhaseSlice.helpers.ts), so it inherits it.
// Harness FIRST so its hoisted mocks register before the store.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { runOpeningPipelineWithRepair, assembleOpeningPipelineResult, getOpeningRepairHints } from '@lib/debate/turnPipeline';
import type { OpeningPipelineInput } from '@lib/debate/turnPipeline';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';

const LONG = 'This is a sufficiently long opening statement that clears the 50-character minimum guard.';

function orchardContext() {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'orchard-trade', framing: { ...manifest.topic.framing, domainPhrase: 'orchard trade policy' } };
  return createTopicContext(manifest, { packRoot: '<test>' });
}

async function openingInputs(): Promise<OpeningPipelineInput[]> {
  mockApi.generateText.mockResolvedValue({ text: '{}' });
  vi.mocked(getOpeningRepairHints).mockReturnValue([]);
  vi.mocked(runOpeningPipelineWithRepair).mockResolvedValue({
    stage_diagnostics: [], total_time_ms: 1, topicAlignmentResult: null, qualityGateResult: null, draft: {},
  } as never);
  vi.mocked(assembleOpeningPipelineResult).mockReturnValue({ statement: LONG, taxonomyRefs: [], meta: { policy_refs: [] } } as never);
  const session = makeSession({ active_povers: ['skeptic', 'safetyist'], phase: 'opening' });
  useDebateStore.setState({
    activeDebate: session as unknown as ReturnType<typeof useDebateStore.getState>['activeDebate'],
    activeDebateId: session.id,
    initialCrossRespondRounds: 0,
  });
  await useDebateStore.getState().runOpeningStatements();
  return vi.mocked(runOpeningPipelineWithRepair).mock.calls.map(c => c[0]);
}

describe('openings pass the bound topic\'s domain phrase (t/2797)', () => {
  afterEach(() => { resetDocumentTopicForTests(); bindDocumentTopic(BUILTIN_AI_CONTEXT); });

  it('a non-AI topic: its phrase reaches every opening pipeline input', async () => {
    resetDocumentTopicForTests();
    bindDocumentTopic(orchardContext());
    const inputs = await openingInputs();
    expect(inputs.length).toBe(2);
    for (const i of inputs) expect(i.domainPhrase).toBe('orchard trade policy');
  });

  it('the built-in AI topic: the phrase stays "AI policy"', async () => {
    const inputs = await openingInputs();
    for (const i of inputs) expect(i.domainPhrase).toBe('AI policy');
  });
});

describe('debatePhaseSlice builds every TurnPipelineInput with the domain phrase (t/2797)', () => {
  const src = readFileSync(path.resolve(process.cwd(), 'src/renderer/hooks/useDebateStore/slices/debatePhaseSlice.ts'), 'utf8');
  const literals = [...src.matchAll(/:\s*TurnPipelineInput\s*=\s*\{([\s\S]*?)\n\s*\};/g)].map(m => m[1]);

  it('finds the slice\'s pipeline inputs (cross-respond and post-termination)', () => {
    expect(literals.length).toBeGreaterThanOrEqual(2);
  });

  it('every one reads storeTopic().domainPhrase at call time (t/2778: the debate store topic accessor)', () => {
    for (const body of literals) expect(body, body.slice(0, 80)).toContain('domainPhrase: storeTopic().domainPhrase');
  });
});
