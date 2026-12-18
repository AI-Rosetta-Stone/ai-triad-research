// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2602 (Quality): the web bridge's research-file calls are desktop-only: they reject with the `desktop_only` error and make NO request (the server serves no /api/research route).
// A write that silently succeeded would look like a saved verdict.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';
import { isDesktopOnly } from './desktopOnly';

describe('web-bridge research files are desktop-only (t/2602)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['readResearchFile', () => api.readResearchFile('comp-linguist/_golden_test_set.json')],
    ['writeResearchFile', () => api.writeResearchFile('comp-linguist/_golden_validation_results.json', { results: [] })],
  ])('%s rejects with desktop_only and sends no request', async (_name, call) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const err = await call().then(() => null, (e: unknown) => e);
    expect(isDesktopOnly(err)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
