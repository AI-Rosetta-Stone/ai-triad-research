// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1308: the 700 px breakpoint between the anchored card and the bottom sheet, and Esc closing without reaching other handlers.

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel: (s: Record<string, unknown>) => unknown) => sel({
    lookupPinnedData: (id: string) => ({ type: 'pov', pov: 'safetyist', node: { id, label: 'Title', category: 'Beliefs', description: 'Desc' } }),
  }),
}));
vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));

import { WhyNodePopover } from './WhyNodePopover';
import { PopoverCard } from './PopoverCard';

function openWith(width: number, onClose = vi.fn()) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  renderWithTopic(<WhyNodePopover nodeId="saf-beliefs-001" anchor={anchor} onClose={onClose} />);
  return { anchor, onClose };
}

describe('WhyNodePopover', () => {
  it('is an anchored card at 700 px and a bottom sheet at 699 px', () => {
    openWith(700);
    expect(screen.getByTestId('why-node-card').classList.contains('why-node-card--sheet')).toBe(false);
  });

  it('is a bottom sheet under 700 px', () => {
    openWith(699);
    expect(screen.getByTestId('why-node-card').classList.contains('why-node-card--sheet')).toBe(true);
  });

  it('switches between card and sheet when the window is resized', () => {
    openWith(1000);
    expect(screen.getByTestId('why-node-card').classList.contains('why-node-card--sheet')).toBe(false);
    act(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 }); window.dispatchEvent(new Event('resize')); });
    expect(screen.getByTestId('why-node-card').classList.contains('why-node-card--sheet')).toBe(true);
  });

  it('Esc closes it and is not passed on to other keydown listeners', () => {
    const { onClose } = openWith(1000);
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    document.removeEventListener('keydown', outside);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(outside).not.toHaveBeenCalled();
  });

  it('the card is not visibility:hidden at any point, so the Close button can take focus (bdc157142)', () => {
    openWith(1000);
    expect(screen.getByTestId('why-node-card').style.visibility).not.toBe('hidden');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });
});

describe('the card closes with the shared × (t/1826)', () => {
  it('the Close button is the CloseX icon button, named Close, with no text', () => {
    renderWithTopic(<PopoverCard anchor={document.body} onClose={() => {}} title="T">body</PopoverCard>);
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.classList.contains('close-x')).toBe(true);
    expect(close.textContent).toBe('');
    expect(close.querySelector('svg')).not.toBeNull();
  });
});
