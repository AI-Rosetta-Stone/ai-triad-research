// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
const record = vi.hoisted(() => vi.fn());
vi.mock('./resilience', () => ({ resilientFetch: fetchMock, categorizeEndpoint: () => 'read' }));
vi.mock('../lib/siteAddress', () => ({ pageAddress: (p: string) => `/t/energy-policy${p}` }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { getTopicManifest } from './topicManifest';

const answer = { id: 'energy-policy', isDefault: false, tools: ['taxonomy'], manifest: {} };
const response = (status: number, body: unknown = answer) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

beforeEach(() => { fetchMock.mockReset(); record.mockReset(); });

describe('getTopicManifest (t/2604)', () => {
  it('returns the request topic answer', async () => {
    fetchMock.mockResolvedValue(response(200));
    expect(await getTopicManifest('energy-policy')).toEqual(answer);
    expect(fetchMock).toHaveBeenCalledWith('/t/energy-policy/api/topic', {}, { timeoutMs: 15_000, maxRetries: 1, critical: false, category: 'read' });
  });

  it('maps 404 to unknown and 503 to unavailable', async () => {
    fetchMock.mockResolvedValue(response(404));
    await expect(getTopicManifest('energy-policy')).rejects.toMatchObject({ code: 'topic_unknown', httpStatus: 404 });
    fetchMock.mockResolvedValue(response(503));
    await expect(getTopicManifest('energy-policy')).rejects.toMatchObject({ code: 'topic_unavailable', httpStatus: 503 });
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('maps other HTTP and parse failures to load failure', async () => {
    fetchMock.mockResolvedValue(response(500));
    await expect(getTopicManifest('energy-policy')).rejects.toMatchObject({ code: 'topic_load_failed', httpStatus: 500 });
    fetchMock.mockResolvedValue(response(200, { not: 'json' }));
    await expect(getTopicManifest('energy-policy')).rejects.toMatchObject({ code: 'topic_load_failed' });
  });

  it('refuses an answer for a different topic', async () => {
    fetchMock.mockResolvedValue(response(200, { ...answer, id: 'other' }));
    await expect(getTopicManifest('energy-policy')).rejects.toMatchObject({ code: 'topic_load_failed' });
  });
});
