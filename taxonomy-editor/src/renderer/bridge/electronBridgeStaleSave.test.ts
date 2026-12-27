// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3558: a save main refused must reach the store as a failed save that keeps the edits, not as success.

import { describe, it, expect, vi, beforeAll } from 'vitest';

const electronAPI = {
  saveTaxonomyFile: vi.fn(),
  saveEdges: vi.fn(),
  saveConflictFile: vi.fn(),
  loadTaxonomyFile: vi.fn().mockResolvedValue({ nodes: [] }),
  loadTaxonomyFilesForEdit: vi.fn().mockResolvedValue([]),
  loadEdges: vi.fn().mockResolvedValue(null),
  loadConflictFiles: vi.fn().mockResolvedValue([]),
};

let api: typeof import('./electron-bridge').api;
beforeAll(async () => {
  vi.stubGlobal('window', Object.assign(window, { electronAPI: new Proxy(electronAPI, { get: (t, k) => (k in t ? t[k as keyof typeof t] : vi.fn()) }) }));
  ({ api } = await import('./electron-bridge'));
});

describe('electron bridge: a save refused because the file changed on disk (t/3558)', () => {
  it.each([
    ['camp file', () => { electronAPI.saveTaxonomyFile.mockResolvedValueOnce({ staleFiles: ['safetyist.json'] }); return api.saveTaxonomyFile('safetyist', {}); }],
    ['edges', () => { electronAPI.saveEdges.mockResolvedValueOnce({ staleFiles: ['edges.json'] }); return api.saveEdges({ edges: [] } as never); }],
    ['conflict', () => { electronAPI.saveConflictFile.mockResolvedValueOnce({ staleFiles: ['conflicts.json'] }); return api.saveConflictFile('c1', {}); }],
  ])('%s: rejects with a code the store treats as "your edits are kept"', async (_name, run) => {
    const { isSaveConflict, saveErrorText } = await import('../hooks/useTaxonomyStore/slices/saveFailure');
    const err = await run().then(() => null, (e: unknown) => e);
    expect(err).not.toBeNull();
    expect(isSaveConflict(err)).toBe(true);
    expect(saveErrorText(err)).toMatch(/^Not saved: \S+\.json changed on disk/);
  });

  it.each([
    [['situations.json'], 'Not saved: situations.json changed on disk after the app loaded it. Your edits are still here.'],
    [['accelerationist.json', 'situations.json'], 'Not saved: accelerationist.json and situations.json changed on disk after the app loaded them. Your edits are still here.'],
  ])("says Design's words for %s", async (staleFiles, words) => {
    electronAPI.saveTaxonomyFile.mockResolvedValueOnce({ staleFiles });
    await expect(api.saveTaxonomyFile('safetyist', {})).rejects.toMatchObject({ problem: words });
  });

  it('only the for-edit reads of edges and conflicts are marked', async () => {
    await api.loadEdges();
    expect(electronAPI.loadEdges).toHaveBeenLastCalledWith();
    await api.loadEdgesForEdit();
    expect(electronAPI.loadEdges).toHaveBeenLastCalledWith({ forEdit: true });
    await api.loadConflictFiles();
    expect(electronAPI.loadConflictFiles).toHaveBeenLastCalledWith();
    await api.loadConflictFilesForEdit();
    expect(electronAPI.loadConflictFiles).toHaveBeenLastCalledWith({ forEdit: true });
  });

  it('a save that was written resolves', async () => {
    electronAPI.saveTaxonomyFile.mockResolvedValueOnce(undefined);
    await expect(api.saveTaxonomyFile('safetyist', {})).resolves.toBeUndefined();
  });

  it('editor loads are marked as such, so main knows what the memory holds', async () => {
    await api.loadTaxonomyFileForEdit('safetyist');
    expect(electronAPI.loadTaxonomyFile).toHaveBeenLastCalledWith('safetyist', { forEdit: true });
    await api.loadTaxonomyFilesForEdit(['safetyist', 'situations']);
    expect(electronAPI.loadTaxonomyFilesForEdit).toHaveBeenLastCalledWith(['safetyist', 'situations']);
  });
});
