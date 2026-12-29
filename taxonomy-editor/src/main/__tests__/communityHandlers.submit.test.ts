// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3060/t/3055 (D-262): 'community-submit' puts publishDiagnosticsAck in the POST body and passes the server's answer through.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchMock = vi.fn();
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  net: { fetch: (...args: unknown[]) => fetchMock(...args) },
  session: { fromPartition: () => ({ fetch: (...args: unknown[]) => fetchMock(...args) }) }, // t/3673
}));
vi.mock('../communityReviewIO.js', () => ({
  isAzureReviewConfigured: vi.fn(() => false), adminReviewQueue: vi.fn(), adminReviewStats: vi.fn(), adminReviewDetail: vi.fn(),
  adminReviewAction: vi.fn(), adminRemoveCommunityItem: vi.fn(),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn(() => null) }));

import { ipcMain } from 'electron';
import { registerCommunityHandlers } from '../ipc/communityHandlers.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const submit = (payload: unknown): Promise<unknown> => {
  const call = (ipcMain.handle as unknown as { mock: { calls: [string, (...a: unknown[]) => Promise<unknown>][] } }).mock.calls.find(([c]) => c === 'community-submit');
  return call![1](null, 'https://community.example.com', payload);
};
const postedBody = (): Record<string, unknown> => JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
const answer = { submissionId: 's1', diagnostics_status: 'published' };

beforeEach(() => {
  (ipcMain.handle as unknown as { mockReset: () => void }).mockReset();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => answer });
  registerCommunityHandlers(BUILTIN_AI_CONTEXT);
});

describe('community-submit publishDiagnosticsAck (t/3060)', () => {
  it('posts the acknowledgement and returns diagnostics_status', async () => {
    expect(await submit({ type: 'debate', data: {}, publishDiagnosticsAck: true })).toEqual(answer);
    expect(postedBody().publishDiagnosticsAck).toBe(true);
  });

  it('posts no acknowledgement when none was given', async () => {
    await submit({ type: 'debate', data: {} });
    expect(postedBody()).not.toHaveProperty('publishDiagnosticsAck');
  });
});
