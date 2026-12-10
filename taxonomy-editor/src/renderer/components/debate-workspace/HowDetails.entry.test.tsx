// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1850: How (details) > Transcript: a row opens the entry detail inside the panel (not a jump), with a way back to the list, a 'Show in transcript' link, the
// tab kept for the route, and the website flag passed through.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { DebateSession } from '@lib/debate/types';

vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: vi.fn() }));
vi.mock('../../../../../docs/debate-how-theory-and-mechanisms.md?raw', () => ({ default: '# T\n' }));
const reg = vi.hoisted(() => ({ select: null as null | ((id: string) => void) }));
vi.mock('../debate-diagnostics/diagnosticsRegistry', () => ({
  getDiagnosticsSection: (id: string) => ({
    id, label: id === 'transcript' ? 'Transcript' : 'Gaps',
    Component: (p: { onSelectEntry?: (id: string) => void }) => { reg.select = p.onSelectEntry ?? null; return <button type="button" onClick={() => p.onSelectEntry?.('S7')}>row S7</button>; },
  }),
}));
const detail = vi.hoisted(() => ({ props: null as Record<string, unknown> | null, boom: false }));
vi.mock('../debate-diagnostics/entryDetail', () => ({
  isEntryTab: (v: unknown) => v === 'details' || v === 'tax-refs',
  EntryDetail: (p: Record<string, unknown>) => { if (detail.boom) throw new Error('Failed to fetch dynamically imported module'); detail.props = p; return <p>detail of {String(p.entryId)}</p>; },
}));

import HowDetails from './HowDetails';

afterEach(() => { cleanup(); detail.props = null; detail.boom = false; reg.select = null; });
const debate = { id: 'd', transcript: [] } as unknown as DebateSession;
const base = { debate, at: null, onOpen: vi.fn(), onSelectEntry: vi.fn() };

describe('HowDetails: the Transcript entry detail', () => {
  it('a row click on the list opens that entry through the route, not a jump to the Transcript view', () => {
    const onOpenEntry = vi.fn(); const onSelectEntry = vi.fn();
    render(<HowDetails {...base} item="transcript" entry={null} onOpenEntry={onOpenEntry} onTab={vi.fn()} onSelectEntry={onSelectEntry} />);
    fireEvent.click(screen.getByRole('button', { name: 'row S7' }));
    expect(onOpenEntry).toHaveBeenCalledWith('S7');
    expect(onSelectEntry).not.toHaveBeenCalled();
  });
  it('a row is a real button, so Enter and Space reach it (keyboard use)', () => {
    render(<HowDetails {...base} item="transcript" entry={null} onOpenEntry={vi.fn()} onTab={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'row S7' }).tagName).toBe('BUTTON');
  });
  it('another Diagnostics item keeps the jump to the statement', () => {
    const onOpenEntry = vi.fn(); const onSelectEntry = vi.fn();
    render(<HowDetails {...base} item="gaps" onOpenEntry={onOpenEntry} onTab={vi.fn()} onSelectEntry={onSelectEntry} />);
    fireEvent.click(screen.getByRole('button', { name: 'row S7' }));
    expect(onSelectEntry).toHaveBeenCalledWith('S7');
    expect(onOpenEntry).not.toHaveBeenCalled();
  });
  it('with an entry it shows the detail (workspace host, the website flag, the tab, Prev/Next through the route) in place of the list', () => {
    const onOpenEntry = vi.fn(); const onTab = vi.fn();
    render(<HowDetails {...base} item="transcript" entry="S7" tab="tax-refs" hosted onOpenEntry={onOpenEntry} onTab={onTab} />);
    expect(screen.getByText('detail of S7')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'row S7' })).toBeNull();
    expect(detail.props).toMatchObject({ entryId: 'S7', host: 'workspace', hosted: true, initialTab: 'tax-refs', onTabChange: onTab });
    (detail.props!.onSelectEntry as (id: string) => void)('S8');
    expect(onOpenEntry).toHaveBeenCalledWith('S8');
  });
  it('an unknown tab is not passed on; the detail falls back to its own default', () => {
    render(<HowDetails {...base} item="transcript" entry="S7" tab="nonsense" onOpenEntry={vi.fn()} onTab={vi.fn()} />);
    expect(detail.props!.initialTab).toBeUndefined();
  });
  it('Back to transcript list returns to the list; Show in transcript is the old jump', () => {
    const onOpenEntry = vi.fn(); const onSelectEntry = vi.fn();
    render(<HowDetails {...base} item="transcript" entry="S7" onOpenEntry={onOpenEntry} onTab={vi.fn()} onSelectEntry={onSelectEntry} />);
    fireEvent.click(screen.getByRole('button', { name: /Back to transcript list/ }));
    expect(onOpenEntry).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByRole('button', { name: 'Show in transcript' }));
    expect(onSelectEntry).toHaveBeenCalledWith('S7');
  });
  it('a detail that fails to load is an alert with Retry inside the panel, not a crash', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    detail.boom = true;
    render(<HowDetails {...base} item="transcript" entry="S7" onOpenEntry={vi.fn()} onTab={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toContain('the entry detail');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Back to transcript list/ })).toBeTruthy(); // the way back stays
    detail.boom = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('detail of S7')).toBeTruthy();
  });
});
