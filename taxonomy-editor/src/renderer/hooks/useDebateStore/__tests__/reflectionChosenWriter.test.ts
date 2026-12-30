// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3828: the model picked for one run writes the reflections; the debate's model is the fallback.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { writeReflection } from '../shared/reflectionModel';

describe('writeReflection with a chosen model (t/3828)', () => {
  it('writes with the chosen model, and its spent limit would not pause the debate', async () => {
    const generate = vi.fn().mockResolvedValue({ text: 'r' });
    await expect(writeReflection('gemini-x', generate, 'd1', 'claude-y')).resolves.toEqual({ text: 'r', model: 'claude-y' });
    expect(generate.mock.calls[0].slice(0, 2)).toEqual(['claude-y', false]);
  });

  it('falls back to the debate\u2019s model and says which could not run', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const generate = vi.fn().mockRejectedValueOnce(new Error('no key')).mockResolvedValue({ text: 'r' });
    await expect(writeReflection('gemini-x', generate, 'd1', 'claude-y')).resolves.toEqual({ text: 'r', model: 'gemini-x', unavailable_model: 'claude-y' });
  });

  it('without a choice the debate\u2019s model writes', async () => {
    const generate = vi.fn().mockResolvedValue({ text: 'r' });
    await writeReflection('gemini-x', generate, 'd1');
    expect(generate.mock.calls[0][0]).toBe('gemini-x');
  });
});
