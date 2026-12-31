// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823, through the real store: an action started on a draft keeps the rule, and a seeded debate is a draft too.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mockApi } from './storeTestHarness';
import { useDebateStore } from '../store';
import { isDraftConfined } from '../../../bridge/draftConfinement';

afterEach(() => useDebateStore.setState({ activeDebate: null }));

const draft = { id: 'd', use: 'test_draft', debate_model: 'm', transcript: [], active_povers: [], topic: { original: 'T', final: 'T' } };

describe('store actions on a draft debate', () => {
  it('keep the rule until they finish, though another debate is opened', async () => {
    let answer!: (v: unknown[]) => void;
    mockApi.listDebateSessionsMeta.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    useDebateStore.setState({ activeDebate: draft as never });
    const work = useDebateStore.getState().loadSessions();
    useDebateStore.setState({ activeDebate: { id: 'other', transcript: [] } as never });
    expect(isDraftConfined()).toBe(true);
    answer([]);
    await work;
    expect(isDraftConfined()).toBe(false);
  });

  it('make a draft debate when seeding one from a draft', async () => {
    const createDebate = vi.fn().mockRejectedValue(new Error('stop here'));
    useDebateStore.setState({
      activeDebate: draft as never, createDebate: createDebate as never,
      explorationSummary: { topic: { final: 'T' }, recommended_config: { pacing: 'moderate', temperature: 0.7 }, cruxes: [] } as never,
    });
    await useDebateStore.getState().startSeededDebate();
    expect(createDebate.mock.calls[0][6]).toBe('m');
    expect(createDebate.mock.calls[0][10]).toMatchObject({ use: 'test_draft' });
  });
});
