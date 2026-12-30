// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3708: an idea's details arriving while the next approval is still saving must be saved too. Real taxonomy store, slow fake disk.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PovTaxonomyFile } from '../../../types/taxonomy';
import { ActionableError } from '@lib/debate/errors';

const disk = vi.hoisted(() => {
  const files = new Map<string, { version: number; text: string }>();
  const read = new Map<string, number>();
  const held = new Map<string, number>();
  return { files, read, held, delay: { save: 0, load: 0 } };
});

const api = vi.hoisted(() => ({
  loadTaxonomyFileForEdit: vi.fn(), loadTaxonomyFilesForEdit: vi.fn(), loadTaxonomyFile: vi.fn(), saveTaxonomyFile: vi.fn(),
  taxonomyFilesInUse: vi.fn(), loadPolicyRegistry: vi.fn(), loadConflictFilesForEdit: vi.fn(), loadConflictClusters: vi.fn(),
  loadAggregatedCruxes: vi.fn(), recountPolicyMembers: vi.fn(), syncCommit: vi.fn(), trackEvent: vi.fn(),
  computeEmbeddings: vi.fn(), updateNodeEmbeddings: vi.fn(),
}));
const ai = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock('@bridge', () => ({ api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../../data/lineageCategories', () => ({ loadLineageCategoriesData: vi.fn() }));
vi.mock('../../../data/lineageLookup', () => ({ loadLineageInfoData: vi.fn() }));
vi.mock('../shared/rateLimitRetry', () => ({ debateGenerateText: ai.generate }));
vi.mock('../shared/modelConfig', () => ({ getConfiguredModel: () => 'test-model' }));
vi.mock('../../../utils/regeneratePlainDescription', async importOriginal => ({ ...await importOriginal<object>(), writePlainDescription: vi.fn(async () => ({})) }));
vi.mock('../../../utils/plainDescriptionQueue', async importOriginal => ({ ...await importOriginal<object>(), writePlainDescriptionsAfterSave: vi.fn() }));

const { markDetailsPending, queueDetails } = await import('./reflectionDetails');
const { useTaxonomyStore } = await import('../../useTaxonomyStore');
const { resetDetailsQueue, useDetailsQueueStore } = await import('../../../utils/detailsQueue');

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const node = (id: string) => ({ id, category: 'Beliefs', label: id, description: 'An idea about AI.', parent_id: null, children: [], situation_refs: [] });
const PREFIX: Record<string, string> = { accelerationist: 'acc', safetyist: 'saf', skeptic: 'skp' };
const HEADER = { _schema_version: '1', _doc: 'd', color_hex: '#000000', last_modified: '2026-12-29' };
const wait = (ms: number) => ms ? new Promise<unknown>(r => setTimeout(r, ms)) : Promise.resolve();

const copy = (name: string) => { const f = disk.files.get(name)!; disk.read.set(name, f.version); return JSON.parse(f.text) as unknown; };
const writeByAnother = (name: string, data: unknown) => disk.files.set(name, { version: disk.files.get(name)!.version + 1, text: JSON.stringify(data) });
const onDisk = (name: string) => (JSON.parse(disk.files.get(name)!.text) as PovTaxonomyFile).nodes;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  disk.read.clear(); disk.held.clear(); disk.delay.save = 0; disk.delay.load = 0;
  for (const camp of CAMPS) disk.files.set(camp, { version: 1, text: JSON.stringify({ ...HEADER, pov: camp, nodes: [node(`${PREFIX[camp]}-beliefs-001`), node(`${PREFIX[camp]}-beliefs-002`)] }) });
  disk.files.set('situations', { version: 1, text: JSON.stringify({ nodes: [] }) });
  api.loadTaxonomyFileForEdit.mockImplementation(async (name: string) => { const out = copy(name); await wait(disk.delay.load); return out; }); // read now, arrives later
  api.loadTaxonomyFilesForEdit.mockImplementation(async (names: string[]) => { const out = names.map(copy); await wait(disk.delay.load); return out; });
  api.loadTaxonomyFile.mockImplementation(async (name: string) => JSON.parse(disk.files.get(name)!.text) as unknown);
  api.taxonomyFilesInUse.mockImplementation(async (names: string[]) => { for (const n of names) disk.held.set(n, disk.read.get(n)!); });
  api.saveTaxonomyFile.mockImplementation(async (name: string, data: unknown) => {
    await wait(disk.delay.save);
    for (const [file, version] of disk.held) {
      if (disk.files.get(file)!.version !== version) { // shaped as bridge/electron-bridge.ts throws it
        throw Object.assign(new ActionableError({ goal: 'Save', problem: `Not saved: ${file} changed on disk after the app loaded it.`, location: 'fake disk', nextSteps: ['Reload'] }), { code: 'FILE_CHANGED_ON_DISK' });
      }
    }
    const version = disk.files.get(name)!.version + 1;
    disk.files.set(name, { version, text: JSON.stringify(data) });
    disk.held.set(name, version);
  });
  api.loadPolicyRegistry.mockResolvedValue({ policies: [] });
  api.loadConflictFilesForEdit.mockResolvedValue([]);
  api.loadConflictClusters.mockResolvedValue({ clusters: [] });
  api.loadAggregatedCruxes.mockResolvedValue({ cruxes: [] });
  api.recountPolicyMembers.mockResolvedValue({});
  api.syncCommit.mockResolvedValue({});
  api.computeEmbeddings.mockResolvedValue({ vectors: [] });
  api.updateNodeEmbeddings.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('details that arrive during another save (t/3708)', () => {
  it('are saved, with nothing left unsaved', async () => {
    resetDetailsQueue();
    const status: Record<string, { status: string }> = {};
    const set = (p: object) => { Object.assign(status, (p as { enrichmentStatus: typeof status }).enrichmentStatus); };
    const get = () => ({ enrichmentStatus: status }) as never;
    const store = () => useTaxonomyStore.getState();
    await store().loadAll();
    await vi.advanceTimersByTimeAsync(0);

    let firstReply!: () => void;
    const reply = { text: JSON.stringify({ epistemic_type: 'e' }) };
    ai.generate.mockReturnValueOnce(new Promise(resolve => { firstReply = () => resolve(reply); })).mockResolvedValue(reply);
    const approve = async (pov: 'accelerationist' | 'safetyist', id: string) => {
      store().updatePovNode(pov, id, { description: `Revised ${id}.` });
      markDetailsPending(pov, id);
      await store().save();
      queueDetails(pov, id, set, get);
    };

    const first = approve('accelerationist', 'acc-beliefs-001');
    await vi.advanceTimersByTimeAsync(100);
    await first;
    disk.delay.save = 500;
    const second = approve('safetyist', 'saf-beliefs-001');
    await vi.advanceTimersByTimeAsync(100);
    firstReply(); // the first idea's details arrive while the second approval is still being written
    await vi.advanceTimersByTimeAsync(10_000);
    await second;

    expect(store().saveError).toBeNull();
    expect([...store().dirty]).toEqual([]);
    expect(useDetailsQueueStore.getState()).toMatchObject({ waiting: 0, failed: [] });
    for (const [file, id] of [['accelerationist', 'acc-beliefs-001'], ['safetyist', 'saf-beliefs-001']]) {
      const saved = onDisk(file).find(n => n.id === id)!;
      expect(saved.graph_attributes).toMatchObject({ epistemic_type: 'e' });
      expect(saved.graph_attributes).not.toHaveProperty('_phrase_regen_pending');
      expect(status[id]).toEqual({ status: 'success' });
    }
  });
});
