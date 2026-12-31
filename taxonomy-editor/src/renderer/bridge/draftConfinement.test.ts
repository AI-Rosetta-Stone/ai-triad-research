// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { confineDraftCalls, setDraftConfinement } from './draftConfinement';
import type { AppAPI } from './types';

const names = ['generateText', 'computeEmbeddings', 'computeQueryEmbedding', 'fetchRelevantNodes', 'generateTextWithSearch', 'fetchClaimAttribution', 'chatSyntheticStatements', 'generateNewsReport', 'draftGlossaryTerm', 'findSimilarEntities', 'nliClassify'] as const;

function bridge() {
  const calls = Object.fromEntries(names.map(n => [n, vi.fn(() => Promise.resolve('ok'))])) as Record<(typeof names)[number], ReturnType<typeof vi.fn>>;
  return { calls, api: confineDraftCalls(calls as unknown as AppAPI, ['nliClassify']) };
}

afterEach(() => setDraftConfinement(() => false));

describe('confineDraftCalls (t/3823)', () => {
  it('adds noFallback and localOnly while a draft debate is open', async () => {
    setDraftConfinement(() => true);
    const { calls, api } = bridge();
    await api.generateText('p', 'm', 1, 0.2, { purpose: 'x' });
    await api.computeEmbeddings(['a'], ['id']);
    await api.computeQueryEmbedding('a');
    await api.fetchRelevantNodes({ pov: 'acc' } as never);
    expect(calls.generateText).toHaveBeenCalledWith('p', 'm', 1, 0.2, { purpose: 'x', noFallback: true });
    expect(calls.computeEmbeddings).toHaveBeenCalledWith(['a'], ['id'], { localOnly: true });
    expect(calls.computeQueryEmbedding).toHaveBeenCalledWith('a', { localOnly: true });
    expect(calls.fetchRelevantNodes).toHaveBeenCalledWith({ pov: 'acc', localOnly: true });
  });

  it('refuses every call that has no such option, without making it', async () => {
    setDraftConfinement(() => true);
    const { calls, api } = bridge();
    for (const name of names.slice(4)) {
      await expect((api[name] as () => Promise<unknown>)()).rejects.toThrow(/another company/);
      expect(calls[name]).not.toHaveBeenCalled();
    }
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
