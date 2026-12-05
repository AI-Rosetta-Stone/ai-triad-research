// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1277: the poll tick's retry of a manifest-seeded repo tree. Single-flight, reports recovery only when
// the load actually succeeded, and does nothing without a commit or once the tree is no longer partial.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../logger.js', () => ({
  log: { storage: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
}));

import { createPartialTreeRetry } from '../storage/partialTreeRetry.js';

function setup(opts: { partial?: boolean; sha?: string | undefined } = {}) {
  const resolvers: Array<(ok: boolean) => void> = [];
  const load = vi.fn(() => new Promise<boolean>((resolve) => { resolvers.push(resolve); }));
  const onRecovered = vi.fn();
  const retry = createPartialTreeRetry({
    isPartial: () => opts.partial ?? true,
    commitSha: () => ('sha' in opts ? opts.sha : 'c'.repeat(40)),
    load,
    onRecovered,
  });
  return { retry, load, onRecovered, resolvers };
}

describe('createPartialTreeRetry (t/1277)', () => {
  it('overlapping ticks share one load: a second call while one is in flight does not start another', async () => {
    const { retry, load, resolvers } = setup();
    const first = retry();
    const second = retry();
    await second;
    expect(load).toHaveBeenCalledTimes(1);
    resolvers[0](true);
    await first;
    const third = retry(); // the guard is released after the first load settles
    expect(load).toHaveBeenCalledTimes(2);
    resolvers[1](true);
    await third;
  });

  it('a load that returns false does not report recovery, and the next tick tries again', async () => {
    const { retry, load, onRecovered, resolvers } = setup();
    const p = retry();
    resolvers[0](false);
    await p;
    expect(onRecovered).not.toHaveBeenCalled();
    const p2 = retry();
    resolvers[1](true);
    await p2;
    expect(load).toHaveBeenCalledTimes(2);
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the tree is not partial or there is no commit to load', async () => {
    const notPartial = setup({ partial: false });
    await notPartial.retry();
    const noSha = setup({ sha: undefined });
    await noSha.retry();
    expect(notPartial.load).not.toHaveBeenCalled();
    expect(noSha.load).not.toHaveBeenCalled();
  });
});
