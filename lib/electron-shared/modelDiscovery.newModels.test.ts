// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3374: a refresh offers every new Gemini text model, numbered or not, and an accepted one gets a menu entry.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let fileContent = '';
vi.mock('fs', () => {
  const readFileSync = vi.fn(() => fileContent);
  const writeFileSync = vi.fn((_p: unknown, data: unknown) => { fileContent = String(data); });
  return { default: { readFileSync, writeFileSync, existsSync: vi.fn(() => true) }, readFileSync, writeFileSync, existsSync: vi.fn(() => true) };
});

import { refreshAIModels } from './modelDiscovery.js';
import { placeInPicker } from './pickerPlacement.js';
import { assertReachableModelsHaveTimeoutFloor, type ModelEntry, type ModelRegistry } from '../ai-client/registry.js';

const gm = (id: string, order?: number): ModelEntry =>
  ({ id, apiModelId: id, label: id, backend: 'gemini', ...(order === undefined ? {} : { picker: { label: id, order } }) });

/** What Google listed on 2026-12-25 (t/3374), with the names it gives them. */
const NOT_TEXT = [
  'gemini-live-1', 'gemini-live-duplex-1', 'gemini-transcribe-1', 'gemini-nano-banana-3', 'gemini-omni-1.2-flash',
  'gemini-decision-2', 'gemini-embedding-2', 'gemini-robotics-er-2', 'gemini-3.8-flash-image', 'gemini-3.8-flash-tts',
  'gemini-2.5-computer-use-preview', 'gemini-flash-latest', 'gemini-pro-latest',
];

const config = () => ({
  backends: [{ id: 'gemini', label: 'Gemini' }],
  models: [gm('gemini-3.8-flash', 30), gm('gemini-3.5-flash-lite', 10)],
  defaults: { gemini: 'gemini-3.5-flash-lite' },
  debateTiers: { advanced: { gemini: 'gemini-3.8-flash' } },
  fallbackChains: { 'gemini-3.5-flash-lite': ['gemini-3.8-flash'] },
});

beforeEach(() => {
  fileContent = JSON.stringify(config());
  const listed = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-helium', ...NOT_TEXT];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) throw new Error(`no network in test: ${url}`);
    const models = listed.map((id) => ({
      name: `models/${id}`,
      displayName: id === 'gemini-helium' ? 'Gemini Helium' : id,
      supportedGenerationMethods: ['generateContent'],
    }));
    return new Response(JSON.stringify({ models }), { status: 200 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const deps = { loadApiKey: (b: string) => (b === 'gemini' ? 'test-key' : null), repoRoot: '/fake', codeReferencedIds: [] as string[] };

describe('a new Gemini model with no number in its name (t/3374)', () => {
  it('is offered, and the non-text models are not', async () => {
    const dry = await refreshAIModels(deps, { dryRun: true });
    expect(dry.proposal?.addedIds).toEqual(['gemini-helium']);
    expect(dry.proposal?.changes).toEqual([]);
    expect(JSON.parse(fileContent)).toEqual(config()); // a refresh alone writes nothing, defaults and tiers included
  });

  it('on accept is in the menu under the provider name, below the default and above the other older ones, changing no default or tier', async () => {
    const dry = await refreshAIModels(deps, { dryRun: true });
    const r = await refreshAIModels(deps, { accept: { principal: 'host:test', proposal: dry.proposal!, approvedBy: 'PI', reason: 'r' } });
    expect(r.written).toBe(true);
    const saved = JSON.parse(fileContent) as { models: ModelEntry[]; defaults: Record<string, string> };
    expect(saved.models.find((m) => m.id === 'gemini-helium')?.picker).toEqual({ label: 'Gemini Helium', order: 20 });
    expect(assertReachableModelsHaveTimeoutFloor({ ...saved, models: saved.models.filter((m) => m.id === 'gemini-helium') } as unknown as ModelRegistry)).toBeUndefined();
    expect(saved.defaults).toEqual(config().defaults);
    expect((saved as unknown as { debateTiers: unknown }).debateTiers).toEqual(config().debateTiers);
  });
});

describe('ignoredModels (t/3378)', () => {
  const withIgnored = (ignoredModels: unknown) => { fileContent = JSON.stringify({ ...config(), ignoredModels }); };

  it('a declined model is not offered, listed or added', async () => {
    withIgnored([{ backend: 'gemini', apiModelId: 'gemini-helium', reason: 'not wanted' }]);
    const r = await refreshAIModels(deps, { dryRun: true });
    expect(r.proposal?.addedIds).toEqual([]);
    expect(r.unplacedModels).toEqual([]);
  });

  it('never removes a registered model that is on the list', async () => {
    withIgnored([{ backend: 'gemini', apiModelId: 'gemini-3.8-flash' }]);
    const r = await refreshAIModels(deps, { dryRun: true });
    expect(r.removedModels).toEqual([]);
    expect(r.proposal?.addedIds).toEqual(['gemini-helium']);
  });

  it('applies nothing from an unreadable entry, and another backend\'s entry does not match', async () => {
    withIgnored(['gemini-helium', { backend: 'claude', apiModelId: 'gemini-helium' }]);
    const r = await refreshAIModels(deps, { dryRun: true });
    expect(r.proposal?.addedIds).toEqual(['gemini-helium']);
  });

  it('keeps the registered entry when the declined apiModelId arrives under its id', async () => {
    const c = config();
    c.models = c.models.map((m) => (m.id === 'gemini-3.8-flash' ? { ...m, apiModelId: 'gemini-3.8-flash-001' } : m));
    fileContent = JSON.stringify({ ...c, ignoredModels: [{ backend: 'gemini', apiModelId: 'gemini-3.8-flash' }] });
    const r = await refreshAIModels(deps, { dryRun: true });
    expect(r.removedModels).toEqual([]);
    expect(r.proposal?.apiModelIdChanges).toEqual([]);
    expect(r.proposal?.changes).toEqual([]);
  });

  it('survives the write of an accept', async () => {
    const ignoredModels = [{ backend: 'gemini', apiModelId: 'gemini-other' }];
    withIgnored(ignoredModels);
    const dry = await refreshAIModels(deps, { dryRun: true });
    await refreshAIModels(deps, { accept: { principal: 'host:test', proposal: dry.proposal!, approvedBy: 'PI', reason: 'r' } });
    expect((JSON.parse(fileContent) as { ignoredModels: unknown }).ignoredModels).toEqual(ignoredModels);
  });
});

describe('placeInPicker', () => {
  it('keeps several new models in their listed order, all above the older ones', () => {
    const c = { backends: [{ id: 'gemini' }], models: [gm('old', 1), gm('a'), gm('b')] };
    expect(placeInPicker(c, ['a', 'b'])).toEqual([]);
    expect(c.models.map((m) => m.picker?.order)).toEqual([1, -1, 0]);
  });

  it('never puts a new model ahead of a default that is first in the menu (t/3374#2)', () => {
    const c = { backends: [{ id: 'gemini' }], defaults: { gemini: 'lite' }, models: [gm('lite', 10), gm('neon', 13), gm('a'), gm('b')] };
    placeInPicker(c, ['a', 'b']);
    expect(c.models.map((m) => m.picker?.order)).toEqual([10, 13, 11, 12]);
  });

  it('starts a provider with no menu entry at 1, and leaves models that were not added alone', () => {
    const c = { backends: [{ id: 'gemini' }], models: [gm('hidden-on-purpose'), gm('a')] };
    placeInPicker(c, ['a']);
    expect(c.models.map((m) => m.picker?.order)).toEqual([undefined, 1]);
  });

  it('names a model the menu cannot show because its provider is not listed', () => {
    const c = { backends: [{ id: 'claude' }], models: [gm('a')] };
    expect(placeInPicker(c, ['a'])).toEqual(['a']);
  });
});
