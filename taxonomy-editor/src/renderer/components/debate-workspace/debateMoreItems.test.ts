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

describe('buildMoreItems — Export and Share (t/1316)', () => {
  const formats = [{ id: 'json', label: 'JSON' }, { id: 'pdf', label: 'PDF' }];
  const share = { label: 'Share', title: 'Submit', disabled: false, onSelect: vi.fn() };

  it('lists the formats as one group under a separator, then Share, after Details/Comments/Diagnostics', () => {
    const items = buildMoreItems(base({ exportFormats: formats, onExport: vi.fn(), share }));
    expect(items.map(x => x.key)).toEqual(['setup', 'comments', 'diagnostics', 'export-json', 'export-pdf', 'share']);
    expect(items.filter(x => x.group).every(x => x.group === 'Export')).toBe(true);
    expect(items.find(x => x.key === 'export-json')?.separatorBefore).toBe(true);
    expect(items.find(x => x.key === 'export-pdf')?.separatorBefore).toBe(false);
    expect(items.find(x => x.key === 'share')?.separatorBefore).toBe(false);
  });

  it("each format is named 'Export as <label>' and calls onExport with its id", () => {
    const onExport = vi.fn();
    const items = buildMoreItems(base({ exportFormats: formats, onExport }));
    const pdf = items.find(x => x.key === 'export-pdf')!;
    expect(pdf.ariaLabel).toBe('Export as PDF');
    pdf.onSelect();
    expect(onExport).toHaveBeenCalledWith('pdf');
  });

  it('with no onExport there is no Export group, and Share takes the separator', () => {
    const items = buildMoreItems(base({ exportFormats: formats, share }));
    expect(items.map(x => x.key)).toEqual(['setup', 'comments', 'diagnostics', 'share']);
    expect(items.find(x => x.key === 'share')?.separatorBefore).toBe(true);
  });

  it('Share carries its disabled state and handler', () => {
    const onSelect = vi.fn();
    const item = buildMoreItems(base({ share: { ...share, disabled: true, onSelect } })).find(x => x.key === 'share')!;
    expect(item.disabled).toBe(true);
    item.onSelect();
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('Restore original (t/2472)', () => {
  const restore = { label: 'Restore original', reason: 'Before the first delete, Dec 17, 10:42 AM', onSelect: vi.fn() };
  it('is absent without a restore point and present, with its muted line, with one', () => {
    expect(keys(base())).not.toContain('restore-original');
    const item = buildMoreItems(base({ restoreOriginal: restore })).find(x => x.key === 'restore-original')!;
    expect(item.label).toBe('Restore original');
    expect(item.reason).toBe(restore.reason);
    item.onSelect();
    expect(restore.onSelect).toHaveBeenCalledTimes(1);
  });
});
