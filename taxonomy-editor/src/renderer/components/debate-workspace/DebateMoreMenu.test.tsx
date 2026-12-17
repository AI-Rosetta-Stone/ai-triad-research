// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1212: the header More menu's keyboard and pointer behaviour (Design t/1195#2).

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DebateMoreMenu } from './DebateMoreMenu';

const items = (onSelect = vi.fn()) => ['A', 'B', 'C'].map(l => ({ key: l, label: l, onSelect }));
const open = () => fireEvent.click(screen.getByRole('button', { name: /^More/ }));
const rows = () => screen.getAllByRole('menuitem');
const key = (k: string) => fireEvent.keyDown(screen.getByRole('menu'), { key: k });

describe('DebateMoreMenu', () => {
  // t/1345 (Quality survivor on #6056): the disabled flag reaches the button, so a disabled row cannot be activated.
  it('a disabled item renders a disabled menuitem that does not select', () => {
    const onSelect = vi.fn();
    render(<DebateMoreMenu items={[{ key: 'a', label: 'A', onSelect }, { key: 'b', label: 'B', onSelect, disabled: true }]} />);
    open();
    const b = screen.getByRole('menuitem', { name: 'B' });
    expect(b).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'A' })).not.toBeDisabled();
    fireEvent.click(b);
    expect(onSelect).not.toHaveBeenCalled();
  });
  it('renders nothing without items', () => {
    const { container } = render(<DebateMoreMenu items={[]} />);
    expect(container.textContent).toBe('');
  });
  it('opens with focus on the first item; ArrowDown moves and wraps from last to first', () => {
    render(<DebateMoreMenu items={items()} />);
    open();
    expect(document.activeElement).toBe(rows()[0]);
    key('ArrowDown'); expect(document.activeElement).toBe(rows()[1]);
    key('ArrowDown'); expect(document.activeElement).toBe(rows()[2]);
    key('ArrowDown'); expect(document.activeElement).toBe(rows()[0]);
  });
  it('ArrowUp moves up and wraps from first to last', () => {
    render(<DebateMoreMenu items={items()} />);
    open();
    key('ArrowUp'); expect(document.activeElement).toBe(rows()[2]);
    key('ArrowUp'); expect(document.activeElement).toBe(rows()[1]);
  });
  it('Home and End jump to the first and last item', () => {
    render(<DebateMoreMenu items={items()} />);
    open();
    key('End'); expect(document.activeElement).toBe(rows()[2]);
    key('Home'); expect(document.activeElement).toBe(rows()[0]);
  });
  it('Tab closes the menu without a selection', () => {
    const onSelect = vi.fn();
    render(<DebateMoreMenu items={items(onSelect)} />);
    open();
    key('Tab');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });
  it('an outside mousedown closes it; a mousedown inside does not', () => {
    render(<><DebateMoreMenu items={items()} /><button>elsewhere</button></>);
    open();
    fireEvent.mouseDown(screen.getByRole('menu'));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('button', { name: 'elsewhere' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('Escape closes it and returns focus to the button; the button toggles it', () => {
    render(<DebateMoreMenu items={items()} />);
    const btn = screen.getByRole('button', { name: /^More/ });
    open();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    key('Escape');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(btn);
    open(); open();
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('choosing an item calls it once and closes the menu; the active item is marked', () => {
    const onSelect = vi.fn();
    render(<DebateMoreMenu items={[{ key: 'a', label: 'A', active: true, onSelect }, { key: 'b', label: 'B', onSelect: vi.fn() }]} />);
    open();
    expect(rows()[0].getAttribute('aria-current')).toBe('true');
    expect(rows()[1].getAttribute('aria-current')).toBeNull();
    fireEvent.click(rows()[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // t/2503: on a phone the menu is a bottom sheet over a backdrop; a tap on the backdrop closes it and focus returns to More.
  it('renders a backdrop while open; a tap on it closes the menu and returns focus to More', () => {
    const { container } = render(<DebateMoreMenu items={items()} />);
    expect(container.querySelector('.debate-more-backdrop')).toBeNull();
    open();
    const backdrop = container.querySelector('.debate-more-backdrop') as HTMLElement;
    expect(backdrop).not.toBeNull();
    fireEvent.mouseDown(backdrop);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(container.querySelector('.debate-more-backdrop')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^More/ }));
  });

  it('popover collision guard: a menu that runs past the right edge is shifted back inside the viewport', () => {
    const rect = (l: number, r: number): DOMRect => ({ left: l, right: r, top: 100, bottom: 200, width: r - l, height: 100, x: l, y: 100, toJSON: () => ({}) });
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'menu' ? rect(900, 1100) : rect(0, 10);
    });
    render(<DebateMoreMenu items={items()} />);
    open();
    expect(screen.getByRole('menu').style.transform).toBe('translateX(-108px)');
    vi.restoreAllMocks();
  });
});
