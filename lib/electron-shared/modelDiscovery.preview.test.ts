// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3005: a refresh says what it adds and removes, an accept is bound to those lists and always signed off, and a
// missing local Ollama model is never removed. Stubbed Groq and Ollama catalogs over an in-memory ai-models.json.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let fileContent = '';
let writes = 0;
vi.mock('fs', () => ({
  default: {
    readFileSync: () => fileContent,
    writeFileSync: (_path: string, data: string) => { fileContent = data; writes++; },
  },
}));

import { refreshAIModels, type RefreshAccept, type RefreshResult } from './modelDiscovery.js';
import { proposalHash } from './refreshPolicy.js';

/** A family name per number, with no digit in it: `fam1` would read as family `fam`, version 1. */
const fam = (n: number) => `fam-${String.fromCharCode(96 + n)}`;
const groq = (n: number, v: number) => ({ id: `groq-${fam(n)}-${v}.0`, apiModelId: `${fam(n)}-${v}.0`, label: `Fam ${String.fromCharCode(64 + n)} ${v}.0`, backend: 'groq' });
const FAMILIES = [1, 2, 3, 4, 5, 6, 7]; // family 8 (`fam-h`) is added or removed by single tests
/** Unchanged families, so replacing seven does not read as a partial catalog (more than half missing). */
const STABLE = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
const OLLAMA = { id: 'ollama-qwen3-coder-next', apiModelId: 'qwen3-coder-next', label: 'qwen3-coder-next', backend: 'ollama' };

let catalog: string[] = [];
let local: string[] = [];
const deps = { loadApiKey: (b: string) => (b === 'groq' ? 'test-key' : null), repoRoot: '/fake', codeReferencedIds: [] as string[] };
const onDisk = () => JSON.parse(fileContent);
const ids = () => onDisk().models.map((m: { id: string }) => m.id).sort();

function seed(models: { id: string; apiModelId: string; label: string; backend: string }[]) {
  fileContent = JSON.stringify({ backends: [], models, defaults: {}, lastRefreshed: null });
}
const accept = (dry: RefreshResult): { accept: RefreshAccept } =>
  ({ accept: { principal: 'host:test', approvedBy: 'PI', reason: 'refresh', proposal: dry.proposal! } });

beforeEach(() => {
  seed([...FAMILIES.map((n) => groq(n, 1)), ...STABLE.map((n) => groq(n, 2))]);
  writes = 0;
  catalog = [...FAMILIES, ...STABLE].map((n) => `${fam(n)}-2.0`);
  local = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('api.groq.com')) return new Response(JSON.stringify({ data: catalog.map((id) => ({ id })) }), { status: 200 });
    if (String(url).includes('/api/tags')) return new Response(JSON.stringify({ models: local.map((name) => ({ name })) }), { status: 200 });
    if (String(url).includes('/api/show')) return new Response('{}', { status: 200 });
    throw new Error(`no network in test: ${url}`);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('t/3005: the result lists what changes, and the accept is bound to it', () => {
  it('7 added and 7 removed with an equal total: both lists, and no write without an accept', async () => {
    const dry = await refreshAIModels(deps, { dryRun: true });
    expect(dry.totalModels).toBe(17); // the registry size, unchanged: not a count of new models
    expect(dry.modelChanges!.added.map((m) => m.id)).toEqual(FAMILIES.map((n) => `groq-${fam(n)}-2.0`));
    expect(dry.modelChanges!.removed).toHaveLength(7);
    expect(dry.modelChanges!.removed[0]).toMatchObject({ id: 'groq-fam-a-1.0', label: 'Fam A 1.0', reason: 'delisted' });
    const bare = await refreshAIModels(deps);
    expect(bare.refusal?.reason).toBe('proposal-required');
    expect(bare.configWarning).toContain('7 added, 7 removed');
    expect(writes).toBe(0);
  });

  it('an accept with no slot changes writes once and signs off the added and removed ids', async () => {
    const dry = await refreshAIModels(deps, { dryRun: true });
    expect(dry.proposal!.changes).toEqual([]);
    const r = await refreshAIModels(deps, accept(dry));
    expect(r.written).toBe(true);
    expect(writes).toBe(1);
    expect(onDisk().signoffs[0]).toMatchObject({ approvedBy: 'PI', slots: [], calibrationEpoch: false, addedIds: dry.proposal!.addedIds, removedIds: dry.proposal!.removedIds });
  });

  it('a removal only is listed and needs an accept', async () => {
    seed([...[...FAMILIES, ...STABLE].map((n) => groq(n, 2)), groq(8, 1)]);
    const dry = await refreshAIModels(deps, { dryRun: true });
    expect(dry.modelChanges!.added).toEqual([]);
    expect(dry.modelChanges!.removed.map((m) => m.id)).toEqual(['groq-fam-h-1.0']);
    expect((await refreshAIModels(deps)).refusal?.reason).toBe('proposal-required');
    expect((await refreshAIModels(deps, accept(dry))).written).toBe(true);
  });

  it('the catalog moving between review and accept refuses with the new lists', async () => {
    const dry = await refreshAIModels(deps, { dryRun: true });
    catalog = [...catalog, 'fam-h-1.0'];
    const r = await refreshAIModels(deps, accept(dry));
    expect(r.refusal?.reason).toBe('proposal-changed');
    expect(r.modelChanges!.added.map((m) => m.id)).toContain('groq-fam-h-1.0');
    expect(writes).toBe(0);
  });

  it('accepted lists that do not match the accepted hash are refused', async () => {
    const dry = await refreshAIModels(deps, { dryRun: true });
    const forged = { ...dry, proposal: { ...dry.proposal!, removedIds: [] } };
    expect((await refreshAIModels(deps, accept(forged))).refusal?.reason).toBe('proposal-changed');
    expect(writes).toBe(0);
  });

  it('nothing to change: nothing to accept, and a bare refresh still writes', async () => {
    seed([...FAMILIES, ...STABLE].map((n) => groq(n, 2)));
    const r = await refreshAIModels(deps);
    expect(r.refusal).toBeUndefined();
    expect(r.modelChanges).toEqual({ added: [], removed: [], relabelled: [], retargeted: [], keptNotOnThisMachine: [] });
    expect(r.prunedChains).toEqual([]);
  });

  it('a registered Ollama model this machine lacks is kept and reported', async () => {
    seed([...[...FAMILIES, ...STABLE].map((n) => groq(n, 2)), OLLAMA]);
    local = ['llama3:8b'];
    const dry = await refreshAIModels(deps, { dryRun: true });
    expect(dry.modelChanges!.removed).toEqual([]);
    expect(dry.modelChanges!.keptNotOnThisMachine).toEqual([OLLAMA]);
    await refreshAIModels(deps, accept(dry));
    expect(ids()).toContain(OLLAMA.id);
    expect(ids()).toContain('ollama-llama3-8b');
  });

  it('pruned fallback-chain targets are on every result, refusals included, also when a slot changes', async () => {
    const config = onDisk();
    config.models.push(groq(8, 1)); // delisted, no successor: pruned. `fam-a-1.0` has one: a proposal slot.
    config.fallbackChains = {
      'groq-fam-k-2.0': ['groq-fam-a-1.0'],
      'groq-fam-l-2.0': ['groq-fam-h-1.0', 'groq-fam-m-2.0'],
    };
    fileContent = JSON.stringify(config);
    const pruned = [{ chain: 'groq-fam-l-2.0', removed: ['groq-fam-h-1.0'] }];

    const dry = await refreshAIModels(deps, { dryRun: true });
    expect(dry.proposal!.changes.map((c) => c.slot)).toEqual(['fallbackChains[groq-fam-k-2.0]']);
    expect(dry.prunedChains).toEqual(pruned);

    const bare = await refreshAIModels(deps);
    expect(bare.refusal?.reason).toBe('proposal-required');
    expect(bare.prunedChains).toEqual(pruned);

    catalog = [...catalog, 'fam-i-1.0'];
    const moved = await refreshAIModels(deps, accept(dry));
    expect(moved.refusal?.reason).toBe('proposal-changed');
    expect(moved.prunedChains).toEqual(pruned);
    expect(writes).toBe(0);

    catalog = catalog.slice(0, -1);
    const done = await refreshAIModels(deps, accept(dry));
    expect(done.written).toBe(true);
    expect(done.prunedChains).toEqual(pruned);
    expect(onDisk().fallbackChains['groq-fam-l-2.0']).toEqual(['groq-fam-m-2.0']);
  });

  it('the hash covers the apiModelId and label of each added entry, not only its id', async () => {
    const dry = await refreshAIModels(deps, { dryRun: true });
    const [first] = dry.modelChanges!.added;
    const bound = (added: NonNullable<RefreshResult['modelChanges']>['added']) => proposalHash(dry.proposal!, added);
    const rest = dry.modelChanges!.added.slice(1);
    expect(bound(dry.modelChanges!.added)).toBe(dry.proposal!.hash);
    expect(bound([{ ...first, apiModelId: `${first.apiModelId}-0901` }, ...rest])).not.toBe(dry.proposal!.hash);
    expect(bound([{ ...first, label: 'Other' }, ...rest])).not.toBe(dry.proposal!.hash);
  });
});

describe('t/3017: a model already registered under another id is not offered again', () => {
  const flash = { id: 'deepseek-deepseek-v4.1-flash', apiModelId: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', backend: 'deepseek' };
  const pro = { id: 'deepseek-deepseek-v4-pro', apiModelId: 'deepseek-v4-pro', label: 'Deepseek V4 Pro', backend: 'deepseek' };
  const twin = { ...flash, id: 'deepseek-deepseek-flash', label: 'Deepseek Flash' };
  const dsDeps = { ...deps, loadApiKey: (b: string) => (b === 'deepseek' ? 'test-key' : null) };
  const serve = (...names: string[]) =>
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('api.deepseek.com')) return new Response(JSON.stringify({ data: names.map((id) => ({ id })) }), { status: 200 });
      throw new Error(`no network in test: ${url}`);
    }));
  const match = { backend: 'deepseek', apiModelId: 'deepseek-flash', offeredId: twin.id, registeredIds: [flash.id] };

  it('keeps the registered entry, says so, and still adds a model with its own apiModelId', async () => {
    seed([flash, pro]);
    serve('deepseek-flash', 'deepseek-v4-pro');
    const same = await refreshAIModels(dsDeps, { dryRun: true });
    expect(same.modelChanges).toMatchObject({ added: [], removed: [], relabelled: [], retargeted: [] });
    expect(same.alreadyRegistered).toEqual([match]);

    serve('deepseek-flash', 'deepseek-v4-pro', 'deepseek-v9-max');
    const more = await refreshAIModels(dsDeps, { dryRun: true });
    expect(more.modelChanges!.added.map((m) => m.apiModelId)).toEqual(['deepseek-v9-max']);
    expect((await refreshAIModels(dsDeps, accept(more))).written).toBe(true);
    expect(ids()).toContain(flash.id);
    expect(ids()).not.toContain(twin.id);
  });

  it('an additive refresh does not add it either', async () => {
    seed([flash, pro]);
    serve('deepseek-flash', 'deepseek-v4-pro');
    const r = await refreshAIModels(dsDeps, { dryRun: true, additive: true });
    expect(r.modelChanges!.added).toEqual([]);
    expect(r.alreadyRegistered).toEqual([match]);
  });

  it('two entries already sharing an apiModelId both stay', async () => {
    seed([flash, twin, pro]);
    serve('deepseek-flash', 'deepseek-v4-pro');
    const r = await refreshAIModels(dsDeps, { dryRun: true });
    expect(r.modelChanges).toMatchObject({ added: [], removed: [] });
    expect(r.alreadyRegistered).toEqual([]);
  });
});
