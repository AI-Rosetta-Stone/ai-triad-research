// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

  it('the stylesheet makes the menu a bottom sheet at 639px and below with 44px rows', () => {
    const css = readFileSync(join(__dirname, 'OverflowMenu.css'), 'utf-8');
    expect(css).toMatch(/@media \(max-width: 639px\) \{[^@]*\.overflow-menu__dropdown \{[^}]*position: fixed;[^}]*bottom: 0/s);
    expect(css).toMatch(/\.overflow-menu__item \{ min-height: 44px/);
  });
});
