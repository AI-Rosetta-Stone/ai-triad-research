// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3558: the app saves whole files from memory, so a save over a file changed on disk since it was loaded undid that change.
 * Real fileIO on a temp data root: load for editing, change the disk the way a script does, save.
 */

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';
import path from 'path';

const hoisted = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/t3558-stale-save-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { root, handlers: new Map<string, (...a: unknown[]) => unknown>() };
});
const tfs = guardedFs(hoisted.root); // t/2240: fixture writes are refused outside this test's temp root

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { hoisted.handlers.set(ch, fn); } },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getAppPath: () => process.cwd(), isPackaged: false },
}));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeEmbeddings: vi.fn(), computeQueryEmbedding: vi.fn() }));

import fs from 'fs';
import { registerTaxonomyHandlers } from '../ipc/taxonomyHandlers.js';
import { resolveDataPath, loadDataConfig, getConflictsDir } from '../fileIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

interface Node { id: string; description: string }
interface CampFile { nodes: Node[] }

let dir: string;

const call = (channel: string, window: number, ...args: unknown[]): unknown => {
  const fn = hoisted.handlers.get(channel);
  if (!fn) throw new Error(`${channel} not registered`);
  return fn({ sender: { id: window } }, ...args);
};
const load = (window: number, pov: string): CampFile => call('load-taxonomy-file', window, pov, { forEdit: true }) as CampFile;
const save = (window: number, pov: string, data: unknown): unknown => call('save-taxonomy-file', window, pov, data);
const file = (name: string): string => path.join(dir, name);
const onDisk = <T = CampFile>(name: string): T => JSON.parse(fs.readFileSync(file(name), 'utf-8')) as T;
const write = (name: string, value: unknown): void => { tfs.writeFileSync(file(name), JSON.stringify(value, null, 2) + '\n'); };
const camp = (prefix: string): CampFile => ({ nodes: [{ id: `${prefix}-beliefs-001`, description: 'first' }, { id: `${prefix}-beliefs-002`, description: 'second' }] });

/** What a script or a data update does: change one idea on disk. */
function scriptChanges(name: string): void {
  const data = onDisk(name);
  data.nodes[1].description = 'changed by a script';
  write(name, data);
}

beforeEach(() => {
  dir = resolveDataPath(loadDataConfig().taxonomy_dir);
  tfs.mkdirSync(dir, { recursive: true });
  tfs.mkdirSync(getConflictsDir(), { recursive: true });
  write('accelerationist.json', camp('acc'));
  write('safetyist.json', camp('saf'));
  write('situations.json', { nodes: [] });
  write('edges.json', { edges: [{ source: 'a', type: 'SUPPORTS', target: 'b', status: 'proposed' }] });
  hoisted.handlers.clear();
  registerTaxonomyHandlers(BUILTIN_AI_CONTEXT);
});

afterEach(() => { tfs.rmSync(hoisted.root, { recursive: true, force: true }); });

describe('a save over a file changed on disk since it was loaded (t/3558)', () => {
  it('writes nothing and names the file: the change on disk survives', () => {
    const memory = load(1, 'accelerationist');
    scriptChanges('accelerationist.json');
    const before = fs.readFileSync(file('accelerationist.json'), 'utf-8');
    memory.nodes[0].description = 'edited in the app';
    expect(save(1, 'accelerationist', memory)).toEqual({ staleFiles: ['accelerationist.json'] });
    expect(fs.readFileSync(file('accelerationist.json'), 'utf-8')).toBe(before);
  });

  it('refuses the other files of the same save too, so a change that spans files is not half written', () => {
    const acc = load(1, 'accelerationist');
    load(1, 'safetyist');
    scriptChanges('safetyist.json');
    acc.nodes[0].description = 'edited in the app';
    expect(save(1, 'accelerationist', acc)).toEqual({ staleFiles: ['safetyist.json'] });
    expect(onDisk('accelerationist.json').nodes[0].description).toBe('first');
  });

  it('covers the situations file', () => {
    const memory = load(1, 'situations');
    write('situations.json', { nodes: [], added_by: 'a script' });
    expect(save(1, 'situations', memory)).toEqual({ staleFiles: ['situations.json'] });
  });

  it('treats a deleted file as changed', () => {
    const memory = load(1, 'accelerationist');
    tfs.rmSync(file('accelerationist.json'));
    expect(save(1, 'accelerationist', memory)).toEqual({ staleFiles: ['accelerationist.json'] });
  });

  it('a later read that does not fill the editor does not hide the change', () => {
    const memory = load(1, 'accelerationist');
    scriptChanges('accelerationist.json');
    call('load-taxonomy-file', 1, 'accelerationist'); // the pre-save re-read, a side panel
    expect(save(1, 'accelerationist', memory)).toEqual({ staleFiles: ['accelerationist.json'] });
  });

  it('reading for editing again clears it, so the save goes through with both changes', () => {
    load(1, 'accelerationist');
    scriptChanges('accelerationist.json');
    const [reloaded] = call('load-taxonomy-files-for-edit', 1, ['accelerationist']) as CampFile[];
    call('taxonomy-files-in-use', 1, ['accelerationist']);
    reloaded.nodes[0].description = 'edited in the app';
    expect(save(1, 'accelerationist', reloaded)).toBeUndefined();
    expect(onDisk('accelerationist.json').nodes.map((n) => n.description)).toEqual(['edited in the app', 'changed by a script']);
  });

  it('a copy the page read but never used does not count: one file of a half-failed load', () => {
    const memory = load(1, 'accelerationist');
    scriptChanges('accelerationist.json');
    load(1, 'accelerationist'); // read again, then thrown away because another file failed
    expect(save(1, 'accelerationist', memory)).toEqual({ staleFiles: ['accelerationist.json'] });
  });

  it('a reload that fails part way does not move what the window is compared against', () => {
    const memory = load(1, 'accelerationist');
    scriptChanges('accelerationist.json');
    tfs.writeFileSync(file('safetyist.json'), '{ half a fi');
    expect(() => call('load-taxonomy-files-for-edit', 1, ['accelerationist', 'safetyist'])).toThrow();
    expect(save(1, 'accelerationist', memory)).toEqual({ staleFiles: ['accelerationist.json'] });
  });
});

describe("the app's own saves (t/3558)", () => {
  it('saving again and again is not refused', () => {
    const memory = load(1, 'accelerationist');
    memory.nodes[0].description = 'one';
    expect(save(1, 'accelerationist', memory)).toBeUndefined();
    memory.nodes[0].description = 'two';
    expect(save(1, 'accelerationist', memory)).toBeUndefined();
  });

  it('a second window saves after it reloads, and not before', () => {
    const first = load(1, 'accelerationist');
    const second = load(2, 'accelerationist');
    first.nodes[0].description = 'from window 1';
    expect(save(1, 'accelerationist', first)).toBeUndefined();
    expect(save(2, 'accelerationist', second)).toEqual({ staleFiles: ['accelerationist.json'] });
    const again = load(2, 'accelerationist');
    call('taxonomy-files-in-use', 2, ['accelerationist']);
    expect(save(2, 'accelerationist', again)).toBeUndefined();
    expect(onDisk('accelerationist.json').nodes[0].description).toBe('from window 1');
  });
});

describe('edges and conflicts (t/3558)', () => {
  const edges = (): { edges: Record<string, unknown>[] } => call('load-edges', 1, { forEdit: true }) as { edges: Record<string, unknown>[] };

  it('a panel that only looks at the edges does not hide a change from the editor (Quality, #8906)', () => {
    const memory = edges();
    write('edges.json', { edges: [] });
    call('load-edges', 1); // How details and the like
    expect(call('save-edges', 1, memory)).toEqual({ staleFiles: ['edges.json'] });
    expect(onDisk<{ edges: unknown[] }>('edges.json').edges).toEqual([]);
  });

  it('edges.json changed on disk: the whole-file save is refused', () => {
    const memory = edges();
    write('edges.json', { edges: [] });
    expect(call('save-edges', 1, memory)).toEqual({ staleFiles: ['edges.json'] });
    expect(onDisk<{ edges: unknown[] }>('edges.json').edges).toEqual([]);
  });

  it("the app's own status change, then the re-read, is not refused", () => {
    edges();
    call('update-edge-status', 1, 0, 'approved');
    expect(call('save-edges', 1, edges())).toBeUndefined();
  });

  it('only edges.json changed: a camp save is refused too and nothing is written, so a rename is not half saved', () => {
    const memory = load(1, 'accelerationist');
    edges();
    write('edges.json', { edges: [] });
    const before = fs.readFileSync(file('accelerationist.json'), 'utf-8');
    memory.nodes[0].id = 'acc-beliefs-009';
    expect(save(1, 'accelerationist', memory)).toEqual({ staleFiles: ['edges.json'] });
    expect(fs.readFileSync(file('accelerationist.json'), 'utf-8')).toBe(before);
  });

  it('no edges.json when read, one made since: camp saves go through, the edges save does not', () => {
    tfs.rmSync(file('edges.json'));
    const memory = load(1, 'accelerationist');
    expect(edges()).toBeNull();
    write('edges.json', { edges: [] });
    expect(save(1, 'accelerationist', memory)).toBeUndefined();
    expect(call('save-edges', 1, { edges: [] })).toEqual({ staleFiles: ['edges.json'] });
  });

  it.each([
    ['status', 'update-edge-status', [0, 'approved']],
    ['direction swap', 'swap-edge-direction', [0]],
    ['bulk status', 'bulk-update-edges', [[0], 'approved']],
  ])("the app's own %s write, re-read for editing, then a camp save goes through", (_name, channel, args) => {
    const memory = load(1, 'accelerationist');
    edges();
    call(channel, 1, ...args);
    edges(); // what the Edge browser does after each of these
    expect(save(1, 'accelerationist', memory)).toBeUndefined();
  });

  const conflictsFile = (): string => path.join(getConflictsDir(), 'conflicts.json');
  const conflicts = (): { claim_id: string; description: string }[] => (JSON.parse(fs.readFileSync(conflictsFile(), 'utf-8')) as { conflicts: { claim_id: string; description: string }[] }).conflicts;
  const writeConflicts = (list: unknown[]): void => { tfs.writeFileSync(conflictsFile(), JSON.stringify({ conflicts: list }, null, 2) + '\n'); };

  it('a conflict save is refused when a camp file is stale, so a rename is not half saved', async () => {
    writeConflicts([{ claim_id: 'c1', description: 'one' }]);
    const memory = call('load-conflict-files', 1, { forEdit: true }) as { claim_id: string }[];
    load(1, 'accelerationist');
    scriptChanges('accelerationist.json');
    expect(await call('save-conflict-file', 1, 'c1', { ...memory[0], description: 'edited' })).toEqual({ staleFiles: ['accelerationist.json'] });
    expect(conflicts()[0].description).toBe('one');
  });

  it('a conflict changed on disk is not overwritten; an unchanged one in the same file still saves, twice', async () => {
    writeConflicts([{ claim_id: 'c1', description: 'one' }, { claim_id: 'c2', description: 'two' }]);
    const memory = call('load-conflict-files', 1, { forEdit: true }) as { claim_id: string; description: string }[];
    writeConflicts([{ claim_id: 'c1', description: 'changed by a script' }, { claim_id: 'c2', description: 'two' }]);
    call('load-conflict-files', 1); // a plain read must not move the note
    expect(await call('save-conflict-file', 1, 'c1', { ...memory[0], description: 'edited' })).toEqual({ staleFiles: ['conflicts.json'] });
    expect(await call('save-conflict-file', 1, 'c2', { ...memory[1], description: 'edited' })).toBeUndefined();
    expect(await call('save-conflict-file', 1, 'c2', { ...memory[1], description: 'edited again' })).toBeUndefined();
    expect(conflicts().map((c) => c.description)).toEqual(['changed by a script', 'edited again']);
  });
});
