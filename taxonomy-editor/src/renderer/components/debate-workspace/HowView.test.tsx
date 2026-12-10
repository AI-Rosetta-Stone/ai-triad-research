// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812 (Quality on #6603, item 5): the user-facing result of the How view's wiring: the failed-list alert with Retry, Loading while a deep link waits, and
// HowDetails only once the list is ready.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { DebateSession } from '@lib/debate/types';

vi.mock('./landOnStatement', () => ({ landOnStatement: vi.fn() }));
const details = vi.hoisted(() => ({ mounts: 0, lastProps: null as Record<string, unknown> | null }));
vi.mock('./HowDetails', () => ({
  default: (p: Record<string, unknown>) => { details.mounts += 1; details.lastProps = p; return <p>HowDetails for {String(p.item)}</p>; },
}));

import { HowView, type HowViewState } from './HowView';
import { landOnStatement } from './landOnStatement';

afterEach(() => { cleanup(); details.mounts = 0; details.lastProps = null; });
const debate = { id: 'd1', transcript: [] } as unknown as DebateSession;
const state = (over: Partial<HowViewState> = {}): HowViewState => ({ item: 'theory', at: null, open: vi.fn(), ready: true, registryFailed: false, retryRegistry: vi.fn(), ...over });

describe('HowView', () => {
  it('while a deep link waits for the list it says Loading and mounts nothing (no HowDetails, no chunk fetched), however long it waits', async () => {
    render(<HowView debate={debate} how={state({ ready: false, item: 'gaps' })} />);
    expect(screen.getByRole('status').textContent).toBe('Loading…');
    await new Promise(r => setTimeout(r, 50));
    expect(details.mounts).toBe(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('a failed list: an alert with Retry (which retries), and the theory page still shows, not an endless Loading', async () => {
    const retry = vi.fn();
    render(<HowView debate={debate} how={state({ registryFailed: true, retryRegistry: retry })} />);
    expect(screen.getByRole('alert').textContent).toContain('The Diagnostics list could not be loaded');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('HowDetails for theory')).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
  });
  it('ready: HowDetails is loaded on demand with the item, heading, opener, and a statement jump that lands on the statement', async () => {
    const open = vi.fn();
    render(<HowView debate={debate} how={state({ item: 'transcript', at: 'gaps', open })} />);
    expect(screen.getByRole('status').textContent).toBe('Loading…'); // the chunk is not here yet
    await waitFor(() => expect(screen.getByText('HowDetails for transcript')).toBeTruthy());
    expect(details.lastProps).toMatchObject({ item: 'transcript', at: 'gaps', onOpen: open, debate });
    (details.lastProps!.onSelectEntry as (id: string) => void)('S7');
    expect(landOnStatement).toHaveBeenCalledWith('d1', 'S7');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('HowView: the entry and the website flag reach HowDetails (Quality on #6622)', () => {
  it('hands hosted, the entry, its tab and the route actions on', async () => {
    const openEntry = vi.fn(); const setEntryTab = vi.fn();
    render(<HowView debate={debate} how={state({ item: 'transcript', entryId: 'e1', tab: 'tax-refs', hosted: true, openEntry, setEntryTab })} />);
    await waitFor(() => expect(screen.getByText('HowDetails for transcript')).toBeTruthy());
    expect(details.lastProps).toMatchObject({ hosted: true, entry: 'e1', tab: 'tax-refs', onOpenEntry: openEntry, onTab: setEntryTab });
  });
  it('hosted is false for the desktop and the entry is null when none is open', async () => {
    render(<HowView debate={debate} how={state({ item: 'transcript' })} />);
    await waitFor(() => expect(screen.getByText('HowDetails for transcript')).toBeTruthy());
    expect(details.lastProps).toMatchObject({ hosted: false, entry: null, tab: null });
  });
});
