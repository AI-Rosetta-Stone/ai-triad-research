// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33): the desktop bridge never sends the export's camps over IPC (a topic context does not clone; the main process exports
// with the topic its handlers were registered with). The other export options pass through unchanged.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './electron-bridge';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';

const ipc = { exportDebateToFile: vi.fn().mockResolvedValue({ cancelled: true }) };

beforeEach(() => { vi.clearAllMocks(); (window as unknown as { electronAPI: unknown }).electronAPI = ipc; });
afterEach(() => { delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

describe('electron bridge export (t/2778)', () => {
  it('drops camps and forwards the rest', async () => {
    await api.exportDebateToFile({ id: 'd1' }, 'markdown', { includeTaxonomyRefs: false, includeReasoning: true, camps: BUILTIN_AI_CONTEXT });
    expect(ipc.exportDebateToFile).toHaveBeenCalledWith({ id: 'd1' }, 'markdown', { includeTaxonomyRefs: false, includeReasoning: true });
  });

  it('forwards an empty options object when none were given', async () => {
    await api.exportDebateToFile({ id: 'd1' }, 'json');
    expect(ipc.exportDebateToFile).toHaveBeenCalledWith({ id: 'd1' }, 'json', {});
  });
});
