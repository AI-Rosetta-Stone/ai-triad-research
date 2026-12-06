// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1212: what the debate header's More menu holds in each view (Design t/1195#2/#3).

import { describe, it, expect, vi } from 'vitest';
import { buildMoreItems, type MoreItemInputs } from './debateMoreItems';

const base = (over: Partial<MoreItemInputs> = {}): MoreItemInputs => ({
  advanced: false, setupLabel: 'Details', onShowSetup: vi.fn(), comments: 3, commentSidebarOpen: false,
  toggleCommentSidebar: vi.fn(), diagnosticsEnabled: false, toggleDiagnostics: vi.fn(), ...over,
});
const keys = (i: MoreItemInputs) => buildMoreItems(i).map(x => x.key);

describe('buildMoreItems', () => {
  it('Simple: setup (named by the caller), Comments without a count, and Diagnostics (t/1319)', () => {
    const items = buildMoreItems(base());
    expect(items.map(x => [x.key, x.label])).toEqual([['setup', 'Details'], ['comments', 'Comments'], ['diagnostics', 'Diagnostics']]);
  });
  it('Advanced: setup, Comments (n), Diagnostics, in that order', () => {
    const items = buildMoreItems(base({ advanced: true, setupLabel: 'Setup' }));
    expect(items.map(x => [x.key, x.label])).toEqual([['setup', 'Setup'], ['comments', 'Comments (3)'], ['diagnostics', 'Diagnostics']]);
  });
  it('no setup item without a handler', () => {
    expect(keys(base({ onShowSetup: undefined }))).toEqual(['comments', 'diagnostics']);
    expect(keys(base({ advanced: true, onShowSetup: undefined }))).toEqual(['comments', 'diagnostics']);
  });
  it('comment count is 0 in Advanced, not hidden', () => {
    expect(buildMoreItems(base({ advanced: true, comments: 0 })).find(x => x.key === 'comments')?.label).toBe('Comments (0)');
  });
  it('active and titles follow the sidebar and diagnostics state; ON label for Diagnostics', () => {
    const items = buildMoreItems(base({ advanced: true, commentSidebarOpen: true, diagnosticsEnabled: true }));
    const c = items.find(x => x.key === 'comments')!, d = items.find(x => x.key === 'diagnostics')!;
    expect([c.active, c.title]).toEqual([true, 'Hide comments sidebar']);
    expect([d.label, d.active, d.title]).toEqual(['Diagnostics ON', true, 'Disable diagnostics mode']);
    const off = buildMoreItems(base({ advanced: true }));
    expect(off.find(x => x.key === 'comments')?.title).toBe('Show comments sidebar');
    expect(off.find(x => x.key === 'comments')?.active).toBe(false);
    expect(off.find(x => x.key === 'diagnostics')?.active).toBe(false);
  });
  it('each item calls its own handler', () => {
    const i = base({ advanced: true });
    for (const it of buildMoreItems(i)) it.onSelect();
    expect(i.onShowSetup).toHaveBeenCalledTimes(1);
    expect(i.toggleCommentSidebar).toHaveBeenCalledTimes(1);
    expect(i.toggleDiagnostics).toHaveBeenCalledTimes(1);
  });
});
