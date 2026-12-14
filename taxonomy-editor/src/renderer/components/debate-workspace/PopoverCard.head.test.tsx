// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2166 (PI report, 'About this perspective'): with no id line the title sits in the head row beside the ×, with no empty row above it. A card with an
// id keeps the id in the head and the title first in the body. The dialog stays named by its title either way; the body is the only part that scrolls.
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PopoverCard } from './PopoverCard';

afterEach(cleanup);
const head = () => screen.getByTestId('why-node-card').querySelector('.why-node-card-head') as HTMLElement;
const bodyOf = () => screen.getByTestId('why-node-card').querySelector('.why-node-card-body') as HTMLElement;

describe('PopoverCard head row (t/2166)', () => {
  it('no code: the title and the × share the head row, and the body does not repeat the title', () => {
    render(<PopoverCard anchor={document.body} onClose={() => {}} title="About this perspective">body text</PopoverCard>);
    expect(within(head()).getByRole('heading', { name: 'About this perspective' })).toBeTruthy();
    expect(within(head()).getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(within(bodyOf()).queryByRole('heading')).toBeNull();
    expect(bodyOf().textContent).toBe('body text');
    expect(head().className).toContain('why-node-card-head--titled');
  });
  it('the dialog is still named by its title (aria-labelledby points at the heading), with and without a code', () => {
    const { rerender } = render(<PopoverCard anchor={document.body} onClose={() => {}} title="About this perspective">x</PopoverCard>);
    expect(screen.getByRole('dialog', { name: 'About this perspective' })).toBeTruthy();
    rerender(<PopoverCard anchor={document.body} onClose={() => {}} code="acc-beliefs-093" title="Host-First Liability">x</PopoverCard>);
    expect(screen.getByRole('dialog', { name: 'Host-First Liability' })).toBeTruthy();
  });
  it('with a code: the id is in the head with the ×, and the title is the first line of the scrolling body', () => {
    render(<PopoverCard anchor={document.body} onClose={() => {}} code="acc-beliefs-093" title="Host-First Liability">x</PopoverCard>);
    expect(within(head()).getByText('acc-beliefs-093')).toBeTruthy();
    expect(within(head()).queryByRole('heading')).toBeNull();
    expect(within(bodyOf()).getByRole('heading', { name: 'Host-First Liability' })).toBeTruthy();
    expect(head().className).not.toContain('why-node-card-head--titled');
  });
  it('the Close button still takes the focus on open', () => {
    render(<PopoverCard anchor={document.body} onClose={() => {}} title="T">x</PopoverCard>);
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });
});

describe('PopoverCard head CSS pins (t/2166): jsdom has no layout, so the wrapping rules are pinned in the source', () => {
  const css = readFileSync(join(__dirname, 'WhyNodePopover.css'), 'utf-8');
  // The declarations of the rule that starts a line with `sel {`.
  const rule = (sel: string): string => {
    const start = css.indexOf(`\n${sel} {`);
    return start < 0 ? '' : css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  };
  it('a long title wraps beside the × and never covers it: the title shrinks (min-width 0) and breaks anywhere, the × is not squeezed', () => {
    const r = rule('.why-node-card-title--head');
    expect(r).toContain('min-width: 0');
    expect(r).toContain('overflow-wrap: anywhere');
    expect(r).toContain('flex: 1 1 auto');
    // Design (p/14#606): two lines, then an ellipsis in a third; never an ellipsis on one line (no nowrap, no text-overflow on a single line).
    expect(r).toContain('-webkit-line-clamp: 3');
    expect(r).not.toContain('nowrap');
    expect(r).not.toContain('text-overflow');
    expect(rule('.why-node-card-head--titled')).toContain('align-items: flex-start');
  });
  it('the x keeps a 44 px target in the bottom sheet, and a head title carries its full text as a tooltip', () => {
    const r = rule('.why-node-card--sheet .close-x');
    expect(r).toContain('width: 44px');
    expect(r).toContain('height: 44px');
    render(<PopoverCard anchor={document.body} onClose={() => {}} title="A very long perspective title">x</PopoverCard>);
    expect(screen.getByRole('heading', { name: 'A very long perspective title' }).getAttribute('title')).toBe('A very long perspective title');
  });
});
