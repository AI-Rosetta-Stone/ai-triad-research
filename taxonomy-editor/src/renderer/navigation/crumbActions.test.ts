// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { withTopActions, scrollPaneToTop } from './crumbActions';

afterEach(() => { document.body.innerHTML = ''; });

describe('withTopActions', () => {
  const top = vi.fn();
  it('gives a lone tool crumb the action', () => {
    const [c] = withTopActions([{ text: 'Cruxes' }], { tool: 'cruxes', placeKey: 'cruxes:none' }, top);
    c.onSelect?.();
    expect(top).toHaveBeenCalledTimes(1);
  });
  it('leaves a crumb with an href or an onSelect alone', () => {
    const own = vi.fn();
    const out = withTopActions([{ text: 'A', href: '/a' }, { text: 'B', onSelect: own }, { text: 'C' }], { tool: 'taxonomy', placeKey: 'taxonomy:x' }, top);
    expect(out[0].onSelect).toBeUndefined();
    expect(out[1].onSelect).toBe(own);
    expect(out[2].onSelect).toBe(top);
  });
  it('covers Taxonomy, the camp, a node label and a claim label', () => {
    const out = withTopActions([{ text: 'Taxonomy' }, { text: 'Skeptic', href: '/taxonomy/skeptic' }, { text: 'Node' }], { tool: 'taxonomy', placeKey: 'taxonomy:n' }, top);
    expect(out.map(c => typeof c.onSelect)).toEqual(['function', 'undefined', 'function']);
  });
  it('leaves a debate item title alone (t/1853) but not the bare Debate crumb', () => {
    const item = withTopActions([{ text: 'Debate', href: '/debate' }, { text: 'Title' }], { tool: 'debate', placeKey: 'debate:d1' }, top);
    expect(item[1].onSelect).toBeUndefined();
    const bare = withTopActions([{ text: 'Debate' }], { tool: 'debate', placeKey: 'debate:none' }, top);
    expect(bare[0].onSelect).toBe(top);
  });
  it('does not mutate the input', () => {
    const input = [{ text: 'Chat' }];
    withTopActions(input, { tool: 'chat', placeKey: 'chat:none' }, top);
    expect(input[0]).toEqual({ text: 'Chat' });
  });
});

describe('scrollPaneToTop', () => {
  it('scrolls the pane and a scrolled inner scroller to 0, and leaves an unscrolled one', () => {
    document.body.innerHTML = '<div class="tab-content"><div id="in"></div><div id="rest"></div></div>';
    const pane = document.querySelector('.tab-content') as HTMLElement;
    const inner = document.getElementById('in') as HTMLElement;
    const rest = document.getElementById('rest') as HTMLElement;
    pane.scrollTop = 40; inner.scrollTop = 90; rest.scrollTop = 0;
    const calls: string[] = [];
    for (const [name, el] of [['pane', pane], ['in', inner], ['rest', rest]] as const) {
      el.scrollTo = ((o: ScrollToOptions) => { calls.push(`${name}:${o.top}`); }) as typeof el.scrollTo;
    }
    scrollPaneToTop();
    expect(calls.sort()).toEqual(['in:0', 'pane:0']);
  });
  it('does nothing without a pane', () => {
    expect(() => scrollPaneToTop()).not.toThrow();
  });
});
