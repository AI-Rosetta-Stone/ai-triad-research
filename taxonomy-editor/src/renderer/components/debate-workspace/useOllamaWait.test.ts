// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const h = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@bridge', () => ({ api: { getOllamaLoadedModels: h.read } }));

import { useOllamaWait, WAIT_AFTER_MS, REREAD_MS } from './useOllamaWait';

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const call = (model = 'ollama-mine') => ({ model, startedAt: Date.now() });
const render = (first = call()) => renderHook(({ c }) => useOllamaWait(c), { initialProps: { c: first as ReturnType<typeof call> | null } });

describe('useOllamaWait (t/3512)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.read.mockReset().mockResolvedValue({ target: 'mine:7b', loaded: ['big:35b'] });
  });
  afterEach(() => vi.useRealTimers());

  it('says nothing and reads nothing for a quick reply', async () => {
    const { result, rerender } = render();
    await pass(WAIT_AFTER_MS - 1000);
    rerender({ c: call() });
    await pass(WAIT_AFTER_MS - 1000);
    expect(result.current).toBeNull();
    expect(h.read).not.toHaveBeenCalled();
  });

  it('says nothing for a cloud model', async () => {
    const { result } = render(call('gemini-3.1-flash-lite'));
    await pass(WAIT_AFTER_MS * 3);
    expect(result.current).toBeNull();
    expect(h.read).not.toHaveBeenCalled();
  });

  it('shows the line after 30 s, reads again every 15 s, and clears when the call ends', async () => {
    const { result, rerender } = render();
    await pass(WAIT_AFTER_MS);
    expect(result.current?.line).toBe('Waiting: the Ollama server has another model loaded, big:35b (30 s so far).');
    h.read.mockResolvedValue({ target: 'mine:7b', loaded: ['mine:7b'] });
    await pass(REREAD_MS);
    expect(result.current?.sentence).toBe('Still waiting for a reply from mine:7b');
    expect(h.read).toHaveBeenCalledTimes(2);
    rerender({ c: null });
    expect(result.current).toBeNull();
  });

  it("reads for the call's own model and counts from its start", async () => {
    const earlier = { model: 'ollama-stage', startedAt: Date.now() - 100_000 };
    const { result } = render(earlier);
    await pass(1000);
    expect(h.read).toHaveBeenCalledWith('ollama-stage');
    expect(result.current?.line).toContain('(1 min 41 s so far)');
  });

  it('still says it is waiting when the read fails', async () => {
    h.read.mockRejectedValue(new Error('refused'));
    const { result } = render();
    await pass(WAIT_AFTER_MS);
    expect(result.current?.sentence).toBe('Still waiting for a reply from the Ollama server');
  });
});
