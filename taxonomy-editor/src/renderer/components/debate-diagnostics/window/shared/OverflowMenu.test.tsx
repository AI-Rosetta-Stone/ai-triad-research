// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { renderWithTopic as render } from '../../../../topic/testing';
import userEvent from '@testing-library/user-event';
import { OverflowMenu } from './OverflowMenu';
import type { OverflowItem } from './OverflowMenu';

const makeItems = (overrides: Partial<OverflowItem>[] = []): OverflowItem[] => {
  const defaults: OverflowItem[] = [
    { id: 'a', label: 'Alpha', enabled: true },
    { id: 'b', label: 'Beta', enabled: true },
    { id: 'c', label: 'Gamma', enabled: false, tooltip: 'No data' },
  ];
  return defaults.map((d, i) => ({ ...d, ...overrides[i] }));
};

describe('OverflowMenu', () => {
  it('renders trigger with "More ▾" when no overflow item is active', () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: /More ▾/ })).toBeInTheDocument();
  });

  it('shows active overflow item label in trigger when active', () => {
    render(<OverflowMenu items={makeItems()} activeId="b" onSelect={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Beta ▾/ })).toBeInTheDocument();
  });

  it('opens dropdown on click and shows all items', async () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Alpha/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Beta/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Gamma/ })).toBeInTheDocument();
  });

  it('disables items that are not enabled', async () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    // aria-disabled, not native disabled — disabled items must stay focusable so
    // arrow-key/Home/End navigation can still land on them (t/3709).
    expect(screen.getByRole('menuitem', { name: /Gamma/ })).toHaveAttribute('aria-disabled', 'true');
  });

  it('calls onSelect and closes dropdown when an enabled item is clicked', async () => {
    const onSelect = vi.fn();
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Alpha/ }));
    expect(onSelect).toHaveBeenCalledWith('a');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('does not call onSelect for disabled items', async () => {
    const onSelect = vi.fn();
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Gamma/ }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('closes on Escape and returns focus to trigger', async () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /More ▾/ });
    await userEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it('navigates items with ArrowDown and ArrowUp', async () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    const menu = screen.getByRole('menu');
    const items = screen.getAllByRole('menuitem');
    // Initial focus on first item
    expect(document.activeElement).toBe(items[0]);
    // ArrowDown to second
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    // ArrowDown to third
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[2]);
    // ArrowDown wraps to first
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    // ArrowUp wraps to last
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]);
  });

  it('Home jumps to first item, End jumps to last', async () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    const menu = screen.getByRole('menu');
    const items = screen.getAllByRole('menuitem');
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('opens with ArrowDown on trigger and focuses first item', async () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /More ▾/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('menu')).toBeInTheDocument();
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
  });

  it('dims trigger when all items are disabled', () => {
    const items = makeItems().map(i => ({ ...i, enabled: false }));
    const { container } = render(<OverflowMenu items={items} activeId={null} onSelect={vi.fn()} />);
    const trigger = container.querySelector('.overflow-menu__trigger');
    expect(trigger?.classList.contains('overflow-menu__trigger--dimmed')).toBe(true);
  });

  it('shows count badge and empty marker when present', async () => {
    const items: OverflowItem[] = [
      { id: 'x', label: 'Tax Refs', enabled: true, count: 3 },
      { id: 'y', label: 'Empty Stage', enabled: true, ranEmpty: true },
    ];
    render(<OverflowMenu items={items} activeId={null} onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    expect(screen.getByText('(3)')).toBeInTheDocument();
    expect(screen.getByText('∅')).toBeInTheDocument();
  });

  it('sets aria-expanded on trigger', async () => {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /More ▾/ });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  it('renders a backdrop while open, and a tap on it closes the menu and returns focus to the trigger (the phone sheet)', async () => {
    const { container } = render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    expect(container.querySelector('.overflow-menu__backdrop')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    const backdrop = container.querySelector('.overflow-menu__backdrop')!;
    expect(backdrop.getAttribute('aria-hidden')).toBe('true');
    fireEvent.mouseDown(backdrop);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /More ▾/ }));
  });

  it('the popover is kept inside the viewport: shifted left past the right edge, flipped above the trigger past the bottom (jsdom has no layout, so the boxes are stubbed)', async () => {
    const rect = (l: number, t: number, r: number, b: number) => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t, x: l, y: t, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.getAttribute('role') === 'menu') return rect(1000, 700, 1180, 900);
      if (this.classList.contains('overflow-menu__trigger')) return rect(1000, 670, 1070, 699);
      return rect(0, 0, 0, 0);
    });
    try {
      render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
      await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
      const menu = screen.getByRole('menu');
      expect(menu.style.transform).toBe(`translateX(${1024 - 8 - 1180}px)`); // jsdom innerWidth is 1024
      expect(menu.style.bottom).toBe('100%');
      expect(menu.style.top).toBe('auto');
    } finally { spy.mockRestore(); }
  });

});

// ---- t/2505, Quality's mutants on #7837: the popover guard's edges and the sheet's CSS, each pinned on its own ----
const rect = (l: number, t: number, r: number, b: number) => ({ left: l, top: t, right: r, bottom: b, width: r - l, height: b - t, x: l, y: t, toJSON: () => ({}) }) as DOMRect;

/** Open the menu with the dropdown and trigger boxes stubbed (jsdom has no layout), in a window of the given size. */
async function openWithBoxes(win: { w: number; h: number }, menu: DOMRect, trigger: DOMRect) {
  const oldW = window.innerWidth; const oldH = window.innerHeight;
  Object.defineProperty(window, 'innerWidth', { value: win.w, configurable: true, writable: true });
  Object.defineProperty(window, 'innerHeight', { value: win.h, configurable: true, writable: true });
  const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') === 'menu') return menu;
    if (this.classList.contains('overflow-menu__trigger')) return trigger;
    return rect(0, 0, 0, 0);
  });
  try {
    render(<OverflowMenu items={makeItems()} activeId={null} onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /More ▾/ }));
    return screen.getByRole('menu');
  } finally {
    spy.mockRestore();
    Object.defineProperty(window, 'innerWidth', { value: oldW, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: oldH, configurable: true, writable: true });
  }
}

describe('OverflowMenu popover guard (640px and up)', () => {
  const overflowing = rect(1000, 700, 1180, 900);
  const trigger = rect(1000, 670, 1070, 699);

  it('does nothing at sheet widths: at 639px and at 600px the CSS owns the layout, even if the boxes would overflow', async () => {
    for (const w of [639, 600]) {
      const menu = await openWithBoxes({ w, h: 800 }, overflowing, trigger);
      expect(menu.style.transform).toBe('');
      expect(menu.style.top).toBe('');
      expect(menu.style.bottom).toBe('');
      cleanup();
    }
  });

  it('runs from 640px: the same boxes shift the popover', async () => {
    const menu = await openWithBoxes({ w: 640, h: 1000 }, overflowing, trigger);
    expect(menu.style.transform).toBe('translateX(-548px)'); // 640 - 8 - 1180, within the clamp (8 - 1000)
  });

  it('flips above the trigger only when there is room above it (trigger top > menu height + 8)', async () => {
    const noRoom = await openWithBoxes({ w: 1024, h: 800 }, rect(100, 700, 280, 900), rect(100, 150, 170, 179));
    expect(noRoom.style.bottom).toBe('');
    expect(noRoom.style.top).toBe('');
    cleanup();
    const room = await openWithBoxes({ w: 1024, h: 800 }, rect(100, 700, 280, 900), rect(100, 670, 170, 699));
    expect(room.style.top).toBe('auto');
    expect(room.style.bottom).toBe('100%');
    cleanup();
    const exactlyNot = await openWithBoxes({ w: 1024, h: 800 }, rect(100, 700, 280, 900), rect(100, 208, 170, 237)); // top 208 == height 200 + 8: no room
    expect(exactlyNot.style.bottom).toBe('');
  });

  it('does not flip when the menu fits above the bottom edge', async () => {
    const menu = await openWithBoxes({ w: 1024, h: 800 }, rect(100, 700, 280, 790), rect(100, 670, 170, 699));
    expect(menu.style.bottom).toBe('');
  });

  it('the left shift is clamped so the popover is never pushed past the left edge', async () => {
    // right 1200 in a 1024 window wants -184, but the left edge is at 20, so it may only move 12 px (to x = 8)
    const menu = await openWithBoxes({ w: 1024, h: 800 }, rect(20, 100, 1200, 200), rect(20, 70, 90, 99));
    expect(menu.style.transform).toBe('translateX(-12px)');
  });

  it('does not shift a popover that already fits', async () => {
    const menu = await openWithBoxes({ w: 1024, h: 800 }, rect(100, 100, 280, 200), rect(100, 70, 170, 99));
    expect(menu.style.transform).toBe('');
  });
});

describe('OverflowMenu.css bottom sheet (639px and below)', () => {
  const css = readFileSync(join(__dirname, 'OverflowMenu.css'), 'utf-8').replace(/\r\n/g, '\n');
  /** The text between the braces of the first `@media (max-width: 639px) {` block. */
  const sheetBlock = (() => {
    const start = css.indexOf('@media (max-width: 639px) {');
    let depth = 0;
    for (let i = css.indexOf('{', start); i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) return css.slice(css.indexOf('{', start) + 1, i);
    }
    throw new Error('no 639px block');
  })();
  const body = (text: string, selector: string) => {
    const at = text.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`${selector} not found`);
    return text.slice(text.indexOf('{', at) + 1, text.indexOf('}', at));
  };
  const outside = css.replace(sheetBlock, '');

  it('the breakpoint is 639px, the same number the component uses (SHEET_MAX_PX)', () => {
    expect(css).toContain('@media (max-width: 639px) {');
    expect(css.match(/@media \(max-width: \d+px\)/g)).toEqual(['@media (max-width: 639px)']);
  });

  it('the sheet is anchored to the bottom edge, full width', () => {
    const d = body(sheetBlock, '.overflow-menu__dropdown');
    expect(d).toMatch(/(?<![-\w])position:\s*fixed/);
    expect(d).toMatch(/(?<![-\w])left:\s*0/);
    expect(d).toMatch(/(?<![-\w])right:\s*0/);
    expect(d).toMatch(/(?<![-\w])bottom:\s*0/);
    expect(d).toMatch(/(?<![-\w])top:\s*auto/);
  });

  it('the sheet is a bounded, scrolling list', () => {
    const d = body(sheetBlock, '.overflow-menu__dropdown');
    expect(d).toMatch(/max-height:\s*min\(70dvh,/);
    expect(d).toMatch(/overflow-y:\s*auto/);
  });

  it('the backdrop is hidden by default (desktop popover) and shown, fixed over the whole screen, only in the sheet block', () => {
    expect(body(outside, '.overflow-menu__backdrop')).toMatch(/display:\s*none/);
    const shown = body(sheetBlock, '.overflow-menu__backdrop');
    expect(shown).toMatch(/display:\s*block/);
    expect(shown).toMatch(/position:\s*fixed/);
    expect(shown).toMatch(/inset:\s*0/);
  });

  it('rows are 44px tall in the sheet only; the popover keeps its compact rows', () => {
    expect(body(sheetBlock, '.overflow-menu__item')).toMatch(/min-height:\s*44px/);
    expect(body(outside, '.overflow-menu__item')).not.toMatch(/min-height/);
  });
});
