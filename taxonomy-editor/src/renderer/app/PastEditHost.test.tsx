// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({ desktop: true, pick: null as null | (() => void), unsubscribe: vi.fn() }));
vi.mock('@bridge', () => ({
  isElectronMode: () => h.desktop,
  api: { onOpenPastEditReview: (cb: () => void) => { h.pick = cb; return h.unsubscribe; } },
}));
vi.mock('../components/debate-workspace/pastEdit/PastEditPage', () => ({
  PastEditPage: ({ onClose }: { onClose: () => void }) => <button onClick={onClose}>close review</button>,
}));

const { PastEditHost } = await import('./PastEditHost');

const view = (place: string) => <PastEditHost place={place}><p>the tab</p></PastEditHost>;
const pick = async () => { await act(async () => { h.pick!(); }); };

afterEach(() => { cleanup(); h.desktop = true; h.pick = null; h.unsubscribe.mockClear(); });

describe('PastEditHost (t/3582)', () => {
  it('shows the tab until the menu item is picked, then the screen, and the tab again on close', async () => {
    render(view('debate'));
    expect(screen.getByText('the tab')).toBeTruthy();
    await pick();
    fireEvent.click(await screen.findByText('close review'));
    expect(screen.getByText('the tab')).toBeTruthy();
  });

  it('closes when the person goes to another tab, and stays closed on the way back', async () => {
    const { rerender } = render(view('debate'));
    await pick();
    await screen.findByText('close review');
    rerender(view('chat'));
    expect(screen.getByText('the tab')).toBeTruthy();
    rerender(view('debate'));
    expect(screen.queryByText('close review')).toBeNull();
  });

  it('does not listen on the website, and stops listening when unmounted', () => {
    h.desktop = false;
    render(view('debate'));
    expect(h.pick).toBeNull();
    cleanup();
    h.desktop = true;
    render(view('debate')).unmount();
    expect(h.unsubscribe).toHaveBeenCalled();
  });
});
