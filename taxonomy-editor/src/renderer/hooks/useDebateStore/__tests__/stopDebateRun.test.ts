// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3774: Stop ends every loop, not only the call in flight. A loop checks its run lease between turns, and each turn
// makes a new abort controller, so cancelling the call alone let the next turn start.

import { describe, it, expect, vi } from 'vitest';
// Harness FIRST so its hoisted vi.mock registrations run before the store imports.
import { makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { runOpeningPipelineWithRepair } from '@lib/debate/turnPipeline';
import { isRunLeaseHeldLocally } from '../shared/debateRunLease';
import { newAbortController } from '../shared/guards';
import { isRunning, subscribeRunCompletion } from '../../../navigation/runningSignal';

type Store = ReturnType<typeof useDebateStore.getState>;

function seedDebate(overrides: Parameters<typeof makeSession>[0] = {}): string {
  const session = makeSession(overrides);
  useDebateStore.setState({ activeDebate: session as unknown as Store['activeDebate'], activeDebateId: session.id, debateError: null });
  return session.id;
}

describe('stopDebateRun (t/3774)', () => {
  it('ends a batch of turns between two turns, reports it as stopped, and leaves the debate free to run', async () => {
    const id = seedDebate();
    const turn = vi.spyOn(useDebateStore.getState(), '_crossRespondLeased').mockImplementation(async () => { newAbortController(); });
    const outcomes: string[] = [];
    const unsubscribe = subscribeRunCompletion(c => outcomes.push(c.outcome));

    await useDebateStore.getState().runUnderDebateLease('test', async (lease) => {
      for (let i = 0; i < 5; i++) {
        if (!lease.isValid()) break;
        await useDebateStore.getState().crossRespond({ lease });
        if (i === 1) {
          expect(isRunning('debate', id)).toBe(true); // in progress between turns too
          useDebateStore.getState().stopDebateRun();
        }
      }
    });
    unsubscribe();

    expect(turn).toHaveBeenCalledTimes(2);
    expect(outcomes).toEqual(['aborted']);
    expect(isRunning('debate', id)).toBe(false);
    expect(isRunLeaseHeldLocally(id)).toBe(false);
    expect(useDebateStore.getState().debateError).toBeNull();
    expect(useDebateStore.getState().runStop).toEqual({ debateId: id, stopping: false });
    expect(await useDebateStore.getState().runUnderDebateLease('again', async () => {})).toBe(true);
    expect(useDebateStore.getState().runStop).toBeNull();
  });

  it('ends the opening statements at the speaker in flight, with no error', async () => {
    const id = seedDebate({ active_povers: ['accelerationist', 'safetyist', 'skeptic'], phase: 'opening' });
    vi.mocked(runOpeningPipelineWithRepair).mockClear();
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async () => {
      useDebateStore.getState().stopDebateRun();
      expect(useDebateStore.getState().runStop).toEqual({ debateId: id, stopping: true });
      return {} as unknown as Awaited<ReturnType<typeof runOpeningPipelineWithRepair>>;
    });

    await useDebateStore.getState().runOpeningStatements();

    const openings = () => (useDebateStore.getState().activeDebate?.transcript ?? []).filter(e => e.type === 'opening');
    expect(openings().map(e => e.status)).toEqual(['stopped']);

    const s = useDebateStore.getState();
    expect(vi.mocked(runOpeningPipelineWithRepair)).toHaveBeenCalledTimes(1);
    expect(s.debateError).toBeNull();
    expect(s.debateGenerating).toBeNull();
    expect(s.runStop).toEqual({ debateId: id, stopping: false });
    expect((s.activeDebate?.transcript ?? []).filter(e => e.type === 'system')).toHaveLength(0);
    expect(isRunLeaseHeldLocally(id)).toBe(false);
    expect((s.activeDebate?.transcript ?? []).filter(e => e.type === 'opening' && e.content.trim())).toHaveLength(0);

    // Resume writes the same card again, from 'generating'.
    let resumed: string | undefined;
    vi.mocked(runOpeningPipelineWithRepair).mockImplementation(async () => {
      resumed = openings()[0]?.status;
      useDebateStore.getState().stopDebateRun();
      return {} as unknown as Awaited<ReturnType<typeof runOpeningPipelineWithRepair>>;
    });
    await useDebateStore.getState().runOpeningStatements();
    expect(resumed).toBe('generating');
    expect(openings().map(e => e.status)).toEqual(['stopped']);
  });

  it("leaves another debate's cards and indicators alone when the stopped run ends after a switch", async () => {
    seedDebate();
    const other = makeSession({ transcript: [{ id: 'other-1', type: 'opening', speaker: 'skeptic', status: 'generating', content: '' }] as never });
    await useDebateStore.getState().runUnderDebateLease('test', async () => {
      useDebateStore.getState().stopDebateRun();
      useDebateStore.setState({ activeDebate: { ...other, id: 'other' } as unknown as Store['activeDebate'], activeDebateId: 'other', debateGenerating: 'skeptic' as never });
    });

    expect(useDebateStore.getState().activeDebate?.transcript.map(e => e.status)).toEqual(['generating']);
    expect(useDebateStore.getState().debateGenerating).toBe('skeptic');
  });
});
