// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3953: the open debate's temperature stays in this page and travels with each generate call that names none.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';
import { aiPacer } from './aiPacer';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn(async (url: unknown, _init?: RequestInit) => json(String(url).includes('/api/auth/me') ? { anonymous: false } : { text: 'ok' }));
const sent = async (temperature?: number) => {
  fetchMock.mockClear();
  await api.generateText('hello', 'a-model', 30_000, temperature);
  const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/ai/generate'))!;
  return JSON.parse(String(call[1]!.body)).temperature as number | undefined;
};

beforeEach(() => { aiPacer.reset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(async () => { await api.setDebateTemperature(null); vi.unstubAllGlobals(); });

describe('web-bridge debate temperature (t/3953)', () => {
  it('sends the open debate\'s temperature, and asks the server to keep nothing', async () => {
    fetchMock.mockClear();
    await api.setDebateTemperature(0.4);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await sent()).toBe(0.4);
  });

  it('keeps a temperature the call names itself', async () => {
    await api.setDebateTemperature(0.4);
    expect(await sent(0.9)).toBe(0.9);
  });

  it('sends none once the debate is left', async () => {
    await api.setDebateTemperature(0.4);
    await api.setDebateTemperature(null);
    expect(await sent()).toBeUndefined();
  });
});
