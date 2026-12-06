// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1321, t/1345: the Why tabs' keyboard model (arrows wrap, Home/End), their roving tabindex, and which tabs are offered.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WhyTabs } from './WhyTabs';

function setup(active: 'why' | 'terms' | 'lineage', hasVocab: boolean) {
  const onSelect = vi.fn();
  render(<WhyTabs activeTier={active} onSelect={onSelect} controlsId="body" hasVocab={hasVocab} lineageCount={2} />);
  return onSelect;
}
const tab = (name: RegExp | string) => screen.getByRole('tab', { name });

describe('WhyTabs keyboard', () => {
  it('ArrowRight on the last tab wraps to the first; ArrowLeft on the first wraps to the last', () => {
    const onSelect = setup('lineage', true);
    fireEvent.keyDown(tab(/Intellectual Lineage/), { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenLastCalledWith('why');
    fireEvent.keyDown(tab('BDI'), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith('lineage');
  });

  it('ArrowRight moves to the next tab, skipping Vocabulary when there are no terms', () => {
    const onSelect = setup('why', false);
    fireEvent.keyDown(tab('BDI'), { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenLastCalledWith('lineage');
  });

  it('Home and End go to the first and last tab', () => {
    const onSelect = setup('terms', true);
    fireEvent.keyDown(tab('Vocabulary'), { key: 'End' });
    expect(onSelect).toHaveBeenLastCalledWith('lineage');
    fireEvent.keyDown(tab('Vocabulary'), { key: 'Home' });
    expect(onSelect).toHaveBeenLastCalledWith('why');
  });

  it('an unrelated key selects nothing; only the active tab is in the Tab order', () => {
    const onSelect = setup('terms', true);
    fireEvent.keyDown(tab('Vocabulary'), { key: 'x' });
    expect(onSelect).not.toHaveBeenCalled();
    expect(tab('Vocabulary').getAttribute('tabindex')).toBe('0');
    expect(tab('BDI').getAttribute('tabindex')).toBe('-1');
    expect(tab('Vocabulary').getAttribute('aria-selected')).toBe('true');
  });

  it('clicking the active tab does nothing; another tab selects it', () => {
    const onSelect = setup('why', true);
    fireEvent.click(tab('BDI'));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(tab('Vocabulary'));
    expect(onSelect).toHaveBeenCalledWith('terms');
  });

  it('the short Lineage label keeps its count and the accessible name stays the full one (t/1321, Quality #6084)', () => {
    setup('why', false);
    const lineage = tab('Intellectual Lineage (2)');
    expect(lineage.querySelector('.debate-why-tab-short')?.textContent).toBe('Lineage (2)');
    expect(lineage.querySelector('.debate-why-tab-full')?.textContent).toBe('Intellectual Lineage (2)');
  });
});
