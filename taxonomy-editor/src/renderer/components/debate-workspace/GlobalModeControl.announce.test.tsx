// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (Design t/2157#4): one polite live-region message per user switch of the toolbar's View.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { GlobalModeControl } from './GlobalModeControl';

/** The store's role: the control is controlled, so the tier it is given follows what it sets. */
function Harness({ onSet }: { onSet: (t: string) => void }) {
  const [tier, setTier] = useState<'brief' | 'why' | 'reasoning'>('brief');
  return <GlobalModeControl defaultTier={tier} setDefaultTier={(t) => { onSet(t); setTier(t as 'brief' | 'why' | 'reasoning'); }} />;
}
const live = () => document.querySelector('[aria-live="polite"]')?.textContent;

describe('GlobalModeControl: announcing a View switch (t/2157)', () => {
  it('says nothing until the reader switches, then "Showing <mode> on all statements"', () => {
    const setDefaultTier = vi.fn();
    render(<Harness onSet={setDefaultTier} />);
    expect(live()).toBe('');
    fireEvent.click(screen.getByRole('radio', { name: 'Why' }));
    expect(setDefaultTier).toHaveBeenCalledWith('why');
    expect(live()).toBe('Showing Why on all statements');
    fireEvent.click(screen.getByRole('radio', { name: 'How' }));
    expect(live()).toBe('Showing How on all statements');
    fireEvent.click(screen.getByRole('radio', { name: 'Statement' }));
    expect(live()).toBe('Showing Statement on all statements');
  });
  it('choosing the segment that is already active announces nothing', () => {
    render(<GlobalModeControl defaultTier="why" setDefaultTier={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Why' }));
    expect(live()).toBe('');
  });
});

// The scroll hold is WIRED into the control (Quality p/19#133): switching the mode, and picking a tier, keep the card nearest the top where it was.
describe('GlobalModeControl: the card nearest the top keeps its place across a switch (t/2157)', () => {
  let tops: { a: number; b: number };
  let scroller: HTMLElement;
  const rect = (top: number, bottom: number): DOMRect => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect);
  beforeEach(() => {
    const host = document.createElement('div');
    host.innerHTML = '<div class="debate-scroll-content"><div class="debate-statement" data-entry-id="a"></div><div class="debate-statement" data-entry-id="b"></div></div>';
    document.body.appendChild(host);
    scroller = host.querySelector('.debate-scroll-content') as HTMLElement;
    tops = { a: -300, b: 40 };
    scroller.getBoundingClientRect = () => rect(0, 600);
    for (const el of host.querySelectorAll<HTMLElement>('.debate-statement')) {
      el.getBoundingClientRect = () => { const id = el.getAttribute('data-entry-id') as 'a' | 'b'; return rect(tops[id], tops[id] + (id === 'a' ? 100 : 200)); };
    }
    scroller.scrollTop = 500;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 1; });
  });
  afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals(); });

  type Tier = 'brief' | 'reasoning' | 'claims' | 'why';
  /** The store's effect on layout: a line more above the anchor card moves it down 22 px. */
  const Layout = ({ tier }: { tier: Tier }) => {
    const [t, setT] = useState<Tier>(tier);
    return <GlobalModeControl defaultTier={t} setDefaultTier={(next) => { tops = { a: -300, b: tops.b + 22 }; setT(next as Tier); }} />;
  };

  it('switching the mode holds the anchor card', () => {
    render(<Layout tier="brief" />);
    fireEvent.click(screen.getByRole('radio', { name: 'Why' }));
    expect(scroller.scrollTop).toBe(522);
  });
  it('picking a tier in the Why or How dropdown holds the anchor card', () => {
    render(<Layout tier="reasoning" />);
    fireEvent.change(screen.getByRole('combobox', { name: 'How view' }), { target: { value: 'claims' } });
    expect(scroller.scrollTop).toBe(522);
  });
});
