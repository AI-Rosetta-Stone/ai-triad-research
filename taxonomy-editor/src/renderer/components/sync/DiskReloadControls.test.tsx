// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { create } from 'zustand';

vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const reload = vi.fn();
const taxonomy = vi.hoisted(() => ({ current: null as null | { setState(p: object): void } }));
vi.mock('../../hooks/useTaxonomyStore', () => {
  const useTaxonomyStore = create<{ saveError: string | null; dirty: Set<string>; dismissSaveError(): void; reloadKeepingEdits(): Promise<unknown> }>(set => ({
    saveError: null, dirty: new Set(), dismissSaveError: () => set({ saveError: null }), reloadKeepingEdits: () => reload(),
  }));
  taxonomy.current = useTaxonomyStore;
  return { useTaxonomyStore };
});

const { DiskReloadControls } = await import('./DiskReloadControls');
const { useDiskReloadStore, clearDiskNotice } = await import('../../hooks/useTaxonomyStore/slices/diskReload');

const BUTTON = { name: 'Reload and keep my edits' };
const refused = () => {
  taxonomy.current!.setState({ saveError: 'Not saved: x changed on disk', dirty: new Set(['accelerationist']) });
  useDiskReloadStore.setState({ refusedText: 'Not saved: x changed on disk', notice: null });
};
const press = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', BUTTON)); }); };

describe('DiskReloadControls (t/3558)', () => {
  beforeEach(() => { vi.clearAllMocks(); refused(); });

  it('offers nothing for another save error', () => {
    taxonomy.current!.setState({ saveError: 'Save failed: boom' });
    render(<DiskReloadControls />);
    expect(screen.queryByRole('button', BUTTON)).toBeNull();
  });

  it('after the reload says the edits are kept but not saved', async () => {
    reload.mockResolvedValue({ ok: true, names: [] });
    render(<DiskReloadControls />);
    await press();
    expect(screen.getByRole('status').textContent).toBe('Reloaded. Your edits are kept but not saved yet. Press Save.');
    expect(screen.queryByRole('button', BUTTON)).toBeNull();
  });

  it('names what also changed on disk, until the store clears it (a save or a discard)', async () => {
    reload.mockResolvedValue({ ok: true, names: ['Idea A', 'Idea B'] });
    render(<DiskReloadControls />);
    await press();
    expect(screen.getByRole('status').textContent).toBe('⚠ Reloaded. These also changed on disk: Idea A, Idea B. Saving replaces those changes with yours.');
    act(() => clearDiskNotice());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a failed reload keeps the button and the reason', async () => {
    reload.mockResolvedValue({ ok: false, error: 'disk gone', names: [] });
    render(<DiskReloadControls />);
    await press();
    expect(screen.getByRole('status').textContent).toBe("Couldn't reload the files. Your edits are still here. disk gone");
    expect(screen.getByRole('button', BUTTON)).toBeEnabled();
  });
});
