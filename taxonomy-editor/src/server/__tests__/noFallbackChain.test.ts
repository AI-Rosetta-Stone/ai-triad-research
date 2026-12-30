// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3819 (PI D-335): with `noFallback`, a failing provider call is never retried on another company. Real generateText, every chain in ai-models.json
// that leaves its company (so a chain added later is covered); only the network is replaced.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const log = vi.hoisted(() => ({ on: false }));
vi.mock('../ai/aiCallLog.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/aiCallLog.js')>()),
  isAICallLogEnabled: () => log.on,
  writeAICallLogEntry: () => {},
}));
vi.mock('../config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config.js')>()),
  getApiKey: async () => 'test-key',
  getApiKeys: async () => ['test-key'],
  getApiKeySource: async () => 'env',
}));

import { generateText, generateTextByUsage, getModelRegistry, resolveBackend, chainModelsToTry } from '../ai/aiBackends.js';

const hosts: string[] = [];
beforeEach(() => {
  hosts.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => { hosts.push(new URL(String(url)).host); return new Response('{"error":{"message":"refused"}}', { status: 400 }); }));
});
afterEach(() => { vi.unstubAllGlobals(); log.on = false; });

const registry = getModelRegistry();
const companyOf = (m: string) => resolveBackend(m, registry);
const claudeModel = (): string => crossing.find((m) => companyOf(m) === 'claude') as string;
const crossing = registry.models.map((m) => m.id).filter((id) => chainModelsToTry(id, false, registry).some((m) => companyOf(m) !== companyOf(id)));

describe('noFallback and the failure chain (t/3819)', () => {
  it('the registry has chains that leave their company (otherwise this file proves nothing)', () => {
    expect(crossing.length).toBeGreaterThan(0);
  });

  it.each(crossing)('%s: only the asked model is tried, at one company', async (model) => {
    expect(chainModelsToTry(model, false, registry, { noFallback: true })).toEqual([model]);
    await expect(generateText('SECRET-DRAFT', model, undefined, 5_000, undefined, { noFallback: true })).rejects.toThrow();
    expect(new Set(hosts).size).toBe(companyOf(model) === 'azure' ? 0 : 1); // Azure has no endpoint here, so its call stops before the network
  });

  it.each([false, true])('the by-usage wrapper the route calls passes the flag through (call log on: %s)', async (on) => {
    log.on = on;
    const model = claudeModel();
    await expect(generateTextByUsage('server.chat-response', { prompt: 'SECRET-DRAFT' }, { model }, undefined, undefined, undefined, true)).rejects.toThrow();
    expect(new Set(hosts).size).toBe(1);
  });

  it('control: without the flag the same call does reach a second company', async () => {
    await expect(generateTextByUsage('server.chat-response', { prompt: 'x' }, { model: claudeModel() })).rejects.toThrow();
    expect(new Set(hosts).size).toBeGreaterThan(1);
  });
});
