// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1818 (PI request): the Definition box grows to fit its whole text, from a floor of 6 rows,
// so the reader never scrolls inside it. jsdom has no layout, so scrollHeight and clientHeight
// are stubbed: content height is 10 px a line, and the floor is 6 lines.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { DefinitionPanel, DEFINITION_MIN_ROWS } from './EditorPanels';

const LINE = 10;
let lines = 1;
const proto = HTMLTextAreaElement.prototype;
const saved = {
  scroll: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight'),
  client: Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight'),
};

beforeEach(() => {
  lines = 1;
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: () => Math.max(lines, DEFINITION_MIN_ROWS) * LINE });
  Object.defineProperty(proto, 'clientHeight', {
    configurable: true,
    get(this: HTMLTextAreaElement) { return this.style.height === 'auto' || !this.style.height ? DEFINITION_MIN_ROWS * LINE : parseFloat(this.style.height) - 2; },
  });
  vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ borderTopWidth: '1px', borderBottomWidth: '1px' }) as CSSStyleDeclaration);
});

afterEach(() => {
  delete (proto as unknown as Record<string, unknown>).scrollHeight;
  delete (proto as unknown as Record<string, unknown>).clientHeight;
  if (saved.scroll) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', saved.scroll);
  if (saved.client) Object.defineProperty(Element.prototype, 'clientHeight', saved.client);
  vi.restoreAllMocks();
});

function panel(value: string) {
  return <DefinitionPanel value={value} draft={{ kind: 'idle' }} turns={[]} canDraft fieldError={null} onChange={() => {}} onDraft={() => {}} />;
}
const box = () => screen.getByLabelText('Definition') as HTMLTextAreaElement;

describe('Definition box grows to fit (t/1818)', () => {
  it('has a floor of 6 rows and stays at it while the text fits', () => {
    render(panel('Short.'));
    expect(DEFINITION_MIN_ROWS).toBe(6);
    expect(box().rows).toBe(6);
    expect(box().style.height).toBe('auto');
  });

  it('a definition longer than the floor gets the whole content height plus the borders, so nothing scrolls inside', () => {
    lines = 9;
    render(panel('A long definition.'));
    expect(box().style.height).toBe(`${9 * LINE + 2}px`);
  });

  it('re-fits when the text changes (typing, Draft again), growing and shrinking back to the floor', () => {
    const { rerender } = render(panel('Short.'));
    lines = 12;
    rerender(panel('Now much longer.'));
    expect(box().style.height).toBe(`${12 * LINE + 2}px`);
    lines = 2;
    rerender(panel('Short again.'));
    expect(box().style.height).toBe('auto');
  });

  it('re-fits when the window resizes (the width sets the line count), and stops listening on unmount', () => {
    const { unmount } = render(panel('Text.'));
    lines = 8;
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(box().style.height).toBe(`${8 * LINE + 2}px`);
    const el = box();
    unmount();
    lines = 20;
    window.dispatchEvent(new Event('resize'));
    expect(el.style.height).toBe(`${8 * LINE + 2}px`);
  });
});
