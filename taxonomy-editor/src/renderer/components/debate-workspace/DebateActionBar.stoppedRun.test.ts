// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3774: the Cross-Respond button's automatic run writes no synthesis once it has been stopped.

import { describe, it, expect, vi } from 'vitest';
import { runAdaptiveCrossRespond } from './DebateActionBar';
import { useDebateStore } from '../../hooks/useDebateStore';

const statement = (n: number) => ({ id: `s${n}`, type: 'statement' });

function seed(statements: number) {
  const debate = { id: 'd1', phase: 'debate', transcript: Array.from({ length: statements }, (_, i) => statement(i)) };
  useDebateStore.setState({ activeDebate: debate as never, activeDebateId: 'd1' });
  return debate;
}

async function run(stopAfterTurns: number | null) {
  let valid = true;
  let turns = 0;
  const debate = seed(3);
  const crossRespond = vi.fn(async () => {
    turns++;
    const now = useDebateStore.getState().activeDebate as unknown as typeof debate;
    useDebateStore.setState({ activeDebate: { ...now, transcript: [...now.transcript, statement(10 + turns)] } as never });
    if (turns === stopAfterTurns) valid = false;
  });
  const synthesis = vi.fn(async () => {});
  await runAdaptiveCrossRespond(debate, crossRespond, synthesis, { debateId: 'd1', caller: 'test', isValid: () => valid, release: () => {} });
  return { turns, synthesis };
}

describe('runAdaptiveCrossRespond after Stop (t/3774)', () => {
  it('runs no further turn and writes no synthesis', async () => {
    const { turns, synthesis } = await run(2);
    expect(turns).toBe(2);
    expect(synthesis).not.toHaveBeenCalled();
  });

  it('writes the synthesis when nothing stopped it', async () => {
    const { synthesis } = await run(null);
    expect(synthesis).toHaveBeenCalledTimes(1);
  });
});
