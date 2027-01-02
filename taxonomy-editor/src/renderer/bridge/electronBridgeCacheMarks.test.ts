// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4017: the bridge forwards named fields only, so the offsets Claude stores by must be one of them.

import { describe, it, expect, vi } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './electron-bridge';

describe('desktop generateText and cachePrefixEnds (t/4017)', () => {
  const generateText = vi.fn().mockResolvedValue({ text: 'ok' });
  vi.stubGlobal('window', { electronAPI: { generateText } });

  it('forwards the offsets', async () => {
    await api.generateText('p', 'm', undefined, undefined, { cachePrefixEnds: [1] });
    expect(generateText.mock.calls.at(-1)![0].cachePrefixEnds).toEqual([1]);
  });

  it('sends no field when there is nothing to store', async () => {
    await api.generateText('p', 'm', undefined, undefined, { cachePrefixEnds: [] });
    expect(generateText.mock.calls.at(-1)![0]).not.toHaveProperty('cachePrefixEnds');
  });
});
