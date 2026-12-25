// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * t/1998: the `load-greatest-hits` IPC handler is the desktop read for the greatest-hits
 * exclusion list — it reads `calibration/greatest-hits.json` under the data root (the same
 * static file the debate engine reads) and returns `{ node_ids }` or null. Drives the REAL
 * handler by mocking `electron` (to capture the registered handler) and `../fileIO.js`
 * (to point the data root at a per-test temp dir); the file read itself runs for real.
 */

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  dataRoot: '',
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
}));

// Only getDataRootPath is exercised by the load-greatest-hits test; the rest are stubbed so
// the module's named imports resolve (they're called lazily inside handlers we don't drive).
vi.mock('../fileIO.js', async () => ({
  getDataRootPath: () => h.dataRoot,
  dataFiles: (await import('../packDataFiles.js')).createDataFiles({ root: () => h.dataRoot, isPack: () => false }),
  discoverSources: () => [],
  loadSummary: () => null,
  loadSnapshot: () => null,
  resolveSourceDocument: () => null,
  loadDataConfig: () => ({}),
  PROJECT_ROOT: '/',
}));

// Imported AFTER the mocks so the handler binds the mocked deps.
import { registerSourceHandlers } from '../ipc/sourceHandlers.js';

function invoke(channel: string, ...args: unknown[]): unknown {
  const fn = h.handlers.get(channel);
  if (!fn) throw new Error(`${channel} not registered`);
  return fn({}, ...args);
}

function writeGreatestHits(raw: string): void {
  const dir = path.join(h.dataRoot, 'calibration');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'greatest-hits.json'), raw);
}

beforeEach(() => {
  h.handlers.clear();
  h.dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ghits-'));
  registerSourceHandlers();
});
afterEach(() => {
  fs.rmSync(h.dataRoot, { recursive: true, force: true });
});

describe('load-greatest-hits IPC handler (t/1998)', () => {
  it('returns { node_ids } from calibration/greatest-hits.json', () => {
    writeGreatestHits(JSON.stringify({ version: 1, node_ids: ['acc-beliefs-001', 'saf-desires-002'] }));
    expect(invoke('load-greatest-hits')).toEqual({ node_ids: ['acc-beliefs-001', 'saf-desires-002'] });
  });

  it('returns { node_ids: [] } when the file omits node_ids', () => {
    writeGreatestHits(JSON.stringify({ version: 1 }));
    expect(invoke('load-greatest-hits')).toEqual({ node_ids: [] });
  });

  it('returns null when calibration/greatest-hits.json is absent', () => {
    expect(invoke('load-greatest-hits')).toBeNull();
  });

  it('returns null when the file is malformed JSON (degrades, never throws)', () => {
    writeGreatestHits('{ not valid json');
    expect(invoke('load-greatest-hits')).toBeNull();
  });

  // v2 forward-compat (t/2003 / DebateTool #241): the file bumped from flat `node_ids` to
  // `nodes: [{ node_id, ... }]`. The handler extracts the ID list from either shape.
  it('reads the v2 shape (nodes[].node_id) and returns { node_ids }', () => {
    writeGreatestHits(JSON.stringify({
      version: 2,
      nodes: [
        { pov: 'acc', bdi_category: 'beliefs', node_id: 'acc-beliefs-085', debate_count: 107, crux_link_count: 2 },
        { pov: 'acc', bdi_category: 'beliefs', node_id: 'acc-beliefs-032', debate_count: 85, crux_link_count: 21 },
      ],
    }));
    expect(invoke('load-greatest-hits')).toEqual({ node_ids: ['acc-beliefs-085', 'acc-beliefs-032'] });
  });

  it('drops v2 entries missing node_id (never surfaces undefined)', () => {
    writeGreatestHits(JSON.stringify({ version: 2, nodes: [{ node_id: 'x' }, { debate_count: 5 }] }));
    expect(invoke('load-greatest-hits')).toEqual({ node_ids: ['x'] });
  });

  it('prefers flat node_ids when a file carries both (v1 precedence)', () => {
    writeGreatestHits(JSON.stringify({ version: 1, node_ids: ['v1-a'], nodes: [{ node_id: 'v2-b' }] }));
    expect(invoke('load-greatest-hits')).toEqual({ node_ids: ['v1-a'] });
  });
});
