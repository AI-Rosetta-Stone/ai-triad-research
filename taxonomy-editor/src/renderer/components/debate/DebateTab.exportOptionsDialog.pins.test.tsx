// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2568 (tests only): pins for DebateExportOptionsDialog.tsx as it is on main, on top of the t/2555 pins in
// DebateTab.loaderAndExportOptions.characterization.test.tsx. These cover what the gate found unread: the class names, the
// reasoning row's enabled and disabled styles, the title for a format other than Markdown or PDF, and the "Error" name used
// when a load or save failure carries no name. The dialog is rendered on its own; the flight recorder is captured.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));

import { ExportOptionsDialog } from './DebateExportOptionsDialog';

const STORAGE_KEY = 'debate-export-options';
const NAMELESS = { toString: () => 'nameless failure' };

function renderDialog(format = 'markdown') {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  const view = render(<ExportOptionsDialog format={format} onCancel={onCancel} onConfirm={onConfirm} />);
  const dialog = screen.getByRole('dialog');
  const [taxonomy, reasoning] = within(dialog).getAllByRole('checkbox') as HTMLInputElement[];
  return { view, dialog, taxonomy, reasoning, onCancel, onConfirm, user: userEvent.setup() };
}

beforeEach(() => {
  h.records.length = 0;
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ExportOptionsDialog: markup (t/2568 pins)', () => {
  it('the overlay, dialog, options, option label and actions carry their class names', () => {
    const { dialog, taxonomy } = renderDialog();
    expect(dialog.className).toBe('dialog');
    expect(dialog.parentElement!.className).toBe('dialog-overlay');
    expect(dialog.querySelector('.debate-tab-export-options')).not.toBeNull();
    expect(taxonomy.closest('label')!.className).toBe('debate-tab-export-option-label');
    const actions = dialog.querySelector('.dialog-actions')!;
    expect(within(actions as HTMLElement).getByRole('button', { name: 'Cancel' }).className).toBe('btn');
    expect(within(actions as HTMLElement).getByRole('button', { name: 'Export' }).className).toBe('btn btn-primary');
  });

  it('a format other than Markdown or PDF is shown as given in the title', () => {
    renderDialog('json');
    expect(screen.getByRole('heading', { name: 'Export json Options' })).toBeInTheDocument();
  });
});

describe('ExportOptionsDialog: the reasoning row style (t/2568 pins)', () => {
  it('enabled: a flex row with a pointer cursor at full opacity, indented 20px', () => {
    const { reasoning } = renderDialog();
    const style = reasoning.closest('label')!.style;
    expect(style.display).toBe('flex');
    expect(style.alignItems).toBe('center');
    expect(style.gap).toBe('8px');
    expect(style.cursor).toBe('pointer');
    expect(style.opacity).toBe('1');
    expect(style.paddingLeft).toBe('20px');
  });

  it('disabled (taxonomy off): a not-allowed cursor at half opacity', async () => {
    const { taxonomy, reasoning, user } = renderDialog();
    await user.click(taxonomy);
    const style = reasoning.closest('label')!.style;
    expect(style.cursor).toBe('not-allowed');
    expect(style.opacity).toBe('0.5');
  });
});

describe('ExportOptionsDialog: failures without an error name (t/2568 pins)', () => {
  it('a load failure with no name is recorded with the name "Error" and falls back to the defaults', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw NAMELESS; });
    const { taxonomy, reasoning } = renderDialog();
    expect(taxonomy.checked).toBe(true);
    expect(reasoning.checked).toBe(true);
    const recs = h.records.filter(r => r.message === 'Failed to load export options from localStorage');
    expect(recs.length).toBeGreaterThanOrEqual(1);
    expect(recs[0]).toEqual({
      type: 'system.error', component: 'debate-tab', level: 'warn',
      message: 'Failed to load export options from localStorage',
      error: { name: 'Error', message: 'nameless failure', stack: undefined },
    });
  });

  it('a save failure with no name is recorded with the name "Error" and still confirms', async () => {
    const { dialog, onConfirm, user } = renderDialog();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw NAMELESS; });
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(h.records.filter(r => r.message === 'Failed to save export options to localStorage')).toEqual([{
      type: 'system.error', component: 'debate-tab', level: 'warn',
      message: 'Failed to save export options to localStorage',
      error: { name: 'Error', message: 'nameless failure', stack: undefined },
    }]);
    expect(onConfirm).toHaveBeenCalledWith({ includeTaxonomyRefs: true, includeReasoning: true });
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});
