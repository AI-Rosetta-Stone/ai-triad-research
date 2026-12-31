// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { confineDraftCalls, setDraftConfinement, holdDraftWork } from './draftConfinement';
import type { AppAPI } from './types';
import registry from '../../../../ai-models.json';

const names = ['generateText', 'computeEmbeddings', 'computeQueryEmbedding', 'fetchRelevantNodes', 'generateTextWithSearch', 'fetchClaimAttribution', 'chatSyntheticStatements', 'generateNewsReport', 'draftGlossaryTerm', 'findSimilarEntities', 'nliClassify'] as const;

const CLAUDE = registry.models.find(m => m.backend === 'claude')!.id;
const GEMINI = registry.models.find(m => m.backend === 'gemini')!.id;
const GROQ = registry.models.find(m => m.backend === 'groq')!.id;
const draft = { use: 'test_draft', debate_model: CLAUDE };

function bridge() {
  const calls = Object.fromEntries(names.map(n => [n, vi.fn(() => Promise.resolve('ok'))])) as Record<(typeof names)[number], ReturnType<typeof vi.fn>>;
  return { calls, api: confineDraftCalls(calls as unknown as AppAPI, ['nliClassify']) };
}

afterEach(() => setDraftConfinement(() => null));

describe('confineDraftCalls (t/3823)', () => {
  it('adds noFallback and localOnly while a draft debate is open', async () => {
    setDraftConfinement(() => draft);
    const { calls, api } = bridge();
    await api.generateText('p', CLAUDE, 1, 0.2, { purpose: 'x' });
    await api.computeEmbeddings(['a'], ['id']);
    await api.computeQueryEmbedding('a');
    await api.fetchRelevantNodes({ pov: 'acc' } as never);
    expect(calls.generateText).toHaveBeenCalledWith('p', CLAUDE, 1, 0.2, { purpose: 'x', noFallback: true });
    expect(calls.computeEmbeddings).toHaveBeenCalledWith(['a'], ['id'], { localOnly: true });
    expect(calls.computeQueryEmbedding).toHaveBeenCalledWith('a', { localOnly: true });
    expect(calls.fetchRelevantNodes).toHaveBeenCalledWith({ pov: 'acc', localOnly: true });
  });

  it('refuses every call that has no such option, without making it', async () => {
    setDraftConfinement(() => draft);
    const { calls, api } = bridge();
    for (const name of names.slice(4)) {
      await expect((api[name] as () => Promise<unknown>)()).rejects.toThrow(/another company/);
      expect(calls[name]).not.toHaveBeenCalled();
    }
  });

  it('refuses a model from a company the author did not choose, or one the registry does not know', async () => {
    setDraftConfinement(() => draft);
    const { calls, api } = bridge();
    for (const model of [GEMINI, 'claude-not-in-the-registry', undefined]) {
      await expect(api.generateText('p', model)).rejects.toThrow(/another company/);
    }
    expect(calls.generateText).not.toHaveBeenCalled();
  });

  it('allows the companies of per-debater and stage models, and the draft test second reader', async () => {
    const { calls, api } = bridge();
    setDraftConfinement(() => ({ ...draft, speaker_models: { accelerationist: GEMINI }, stage_models: { cite: GROQ } }));
    await api.generateText('p', GEMINI);
    await api.generateText('p', GROQ);
    setDraftConfinement(() => ({ draft_test: { ai_companies: { run: 'claude', check: 'gemini' } } }));
    await api.generateText('p', GEMINI);
    await expect(api.generateText('p', GROQ)).rejects.toThrow(/another company/);
    expect(calls.generateText).toHaveBeenCalledTimes(3);
  });

  it('refuses a model that only one of two drafts in force chose', async () => {
    const { calls, api } = bridge();
    setDraftConfinement(() => ({ id: 'a', ...draft }));
    let finish!: () => void;
    const work = holdDraftWork(new Promise<void>(resolve => { finish = resolve; }));
    setDraftConfinement(() => ({ id: 'b', use: 'test_draft', debate_model: GEMINI }));
    await expect(api.generateText('p', CLAUDE)).rejects.toThrow(/another company/);
    await expect(api.generateText('p', GEMINI)).rejects.toThrow(/another company/);
    expect(calls.generateText).not.toHaveBeenCalled();
    finish();
    await work;
    await api.generateText('p', GEMINI);
    expect(calls.generateText).toHaveBeenCalledTimes(1);
  });

  it('changes nothing for a debate that is not a draft', async () => {
    const { calls, api } = bridge();
    await api.generateText('p', 'm');
    await api.computeQueryEmbedding('a');
    await api.generateTextWithSearch('p');
    expect(calls.generateText).toHaveBeenCalledWith('p', 'm', undefined, undefined, undefined);
    expect(calls.computeQueryEmbedding).toHaveBeenCalledWith('a', undefined);
    expect(calls.generateTextWithSearch).toHaveBeenCalledWith('p');
  });
});
