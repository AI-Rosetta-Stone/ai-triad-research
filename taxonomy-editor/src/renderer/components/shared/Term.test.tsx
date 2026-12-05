// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1191: the glossary Term opens on hover (after a delay), keyboard focus and tap; stays open over the card; closes on Escape,
// leaving and a tap outside; an unknown term is plain text. Plus the glossary data's shape.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { Term, HOVER_DELAY_MS } from './Term';
import { GLOSSARY, findGlossaryEntry } from './glossary';

const STEELMAN = findGlossaryEntry('Steelman')!;

beforeEach(() => { vi.useFakeTimers(); record.mockReset(); });
afterEach(() => vi.useRealTimers());

describe('glossary data (t/1191)', () => {
  it('has the 12 core terms, each with a tooltip line and a longer line', () => {
    expect(GLOSSARY).toHaveLength(12);
    for (const e of GLOSSARY) {
      expect(e.term.length).toBeGreaterThan(0);
      expect(e.tooltip.length).toBeGreaterThan(10);
      expect(e.longer.length).toBeGreaterThan(10);
    }
    expect(new Set(GLOSSARY.map((e) => e.term.toLowerCase())).size).toBe(12);
  });

  it('finds a term ignoring case and padding', () => {
    expect(findGlossaryEntry('  steelMAN ')?.term).toBe('Steelman');
    expect(findGlossaryEntry('nonsense')).toBeUndefined();
  });
});

describe('Term (t/1191)', () => {
  it('shows nothing until hovered, and then only after the delay', () => {
    render(<Term term="Steelman" />);
    const trigger = screen.getByRole('button', { name: 'Steelman' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerEnter(trigger.parentElement!);
    act(() => { vi.advanceTimersByTime(HOVER_DELAY_MS - 1); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => { vi.advanceTimersByTime(2); });
    expect(screen.getByRole('tooltip').textContent).toBe(STEELMAN.tooltip);
    expect(trigger.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
  });

  it('a quick pass over the text never opens it', () => {
    render(<Term term="Steelman" />);
    const wrap = screen.getByRole('button').parentElement!;
    fireEvent.pointerEnter(wrap);
    fireEvent.pointerLeave(wrap);
    act(() => { vi.advanceTimersByTime(HOVER_DELAY_MS * 2); });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('opens on keyboard focus and closes on blur', () => {
    render(<Term term="Crux" />);
    const trigger = screen.getByRole('button', { name: 'Crux' });
    fireEvent.focus(trigger);
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.blur(trigger);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('opens and closes on tap/click, and closes on Escape', () => {
    render(<Term term="Situation" />);
    const trigger = screen.getByRole('button', { name: 'Situation' });
    fireEvent.click(trigger);
    expect(screen.getByRole('tooltip')).toBeTruthy();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('stays open while the pointer is on the card, and closes on a tap elsewhere', () => {
    render(<div><Term term="Taxonomy" /><p>elsewhere</p></div>);
    fireEvent.click(screen.getByRole('button', { name: 'Taxonomy' }));
    const tip = screen.getByRole('tooltip');
    fireEvent.pointerEnter(tip.parentElement!); // the card is inside the same wrapper: no close
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows the given children instead of the term, and renders an unknown term as plain text with a WARN', () => {
    const { container } = render(<><Term term="Steelman">steelmanning</Term> <Term term="Unheard-of" /></>);
    expect(screen.getByRole('button', { name: 'steelmanning' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Unheard-of' })).toBeNull();
    expect(container.textContent).toContain('Unheard-of');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'term' }));
  });
});

describe('Term: a real pointer click and placement (t/1191, Design p/25#498)', () => {
  it('a real click (pointerdown, focus, click) leaves the card open, and a second click closes it', async () => {
    vi.useRealTimers(); // user-event waits on real timers
    const user = userEvent.setup();
    render(<Term term="Steelman" />);
    const trigger = screen.getByRole('button', { name: 'Steelman' });
    await user.click(trigger);
    expect(screen.getByRole('tooltip')).toBeTruthy();
    await user.click(trigger);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('a click on a card that hover opened keeps it open instead of closing it', async () => {
    vi.useRealTimers(); // user-event waits on real timers
    const user = userEvent.setup();
    render(<Term term="Steelman" />);
    const trigger = screen.getByRole('button', { name: 'Steelman' });
    await user.hover(trigger);
    await act(async () => { await new Promise((r) => setTimeout(r, HOVER_DELAY_MS + 50)); });
    expect(screen.getByRole('tooltip')).toBeTruthy();
    await user.click(trigger);
    expect(screen.getByRole('tooltip')).toBeTruthy();
  });

  it('keyboard Tab focus opens the card and Escape closes it', async () => {
    vi.useRealTimers(); // user-event waits on real timers
    const user = userEvent.setup();
    render(<Term term="Crux" />);
    await user.tab();
    expect(screen.getByRole('tooltip')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  const rectOf = (r: Partial<DOMRect>) => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this.getAttribute('role') === 'tooltip' ? { left: 0, top: 100, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}), ...r } : new DOMRect()) as DOMRect;
  });

  it('shifts the card left when it would run off the right edge', () => {
    vi.stubGlobal('innerWidth', 390);
    rectOf({ left: 300, right: 580 });
    render(<Term term="Crux" />);
    fireEvent.click(screen.getByRole('button', { name: 'Crux' }));
    expect(screen.getByRole('tooltip').style.transform).toBe('translateX(-198px)'); // 390 - 8 - 580
    vi.unstubAllGlobals(); vi.restoreAllMocks();
  });

  it('opens below the term when there is no room above', () => {
    vi.stubGlobal('innerWidth', 1280);
    rectOf({ left: 20, right: 300, top: 2 });
    render(<Term term="Crux" />);
    fireEvent.click(screen.getByRole('button', { name: 'Crux' }));
    expect(screen.getByRole('tooltip').className).toContain('glossary-term-tooltip--below');
    vi.unstubAllGlobals(); vi.restoreAllMocks();
  });
});

describe('Term: touch, edges and reopening (t/1213)', () => {
  it('a touch pointer never starts the hover timer, so a tap is not marked hover-opened (late emulated mouseenter)', () => {
    render(<Term term="Steelman" />);
    const trigger = screen.getByRole('button', { name: 'Steelman' });
    fireEvent.pointerEnter(trigger.parentElement!, { pointerType: 'touch' });
    act(() => { vi.advanceTimersByTime(HOVER_DELAY_MS * 2); });
    expect(screen.queryByRole('tooltip')).toBeNull(); // the emulated hover does nothing
    fireEvent.click(trigger); // the tap opens it, marked as a click
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.pointerEnter(trigger.parentElement!, { pointerType: 'touch' });
    act(() => { vi.advanceTimersByTime(HOVER_DELAY_MS * 2); });
    fireEvent.click(trigger); // the next tap closes it
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  const rectOf = (r: Partial<DOMRect>) => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this.getAttribute('role') === 'tooltip' ? { left: 0, top: 100, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}), ...r } : new DOMRect()) as DOMRect;
  });

  it('shifts the card right when it would run off the left edge', () => {
    vi.stubGlobal('innerWidth', 1280);
    rectOf({ left: -50, right: 230 });
    render(<Term term="Crux" />);
    fireEvent.click(screen.getByRole('button', { name: 'Crux' }));
    expect(screen.getByRole('tooltip').style.transform).toBe('translateX(58px)'); // 8 - (-50)
    vi.unstubAllGlobals(); vi.restoreAllMocks();
  });

  it('measures fresh on reopen: a shift from one open does not carry into the next', () => {
    vi.stubGlobal('innerWidth', 390);
    const spy = rectOf({ left: 300, right: 580 });
    render(<Term term="Crux" />);
    const trigger = screen.getByRole('button', { name: 'Crux' });
    fireEvent.click(trigger);
    expect(screen.getByRole('tooltip').style.transform).toBe('translateX(-198px)');
    fireEvent.click(trigger); // close
    spy.mockRestore();
    rectOf({ left: 20, right: 300 }); // fits now
    fireEvent.click(trigger);
    expect(screen.getByRole('tooltip').style.transform).toBe('translateX(0px)');
    vi.unstubAllGlobals(); vi.restoreAllMocks();
  });
});

describe('Term: touch leave and placement reset (t/1216)', () => {
  it('a touch pointer leaving does not close a card that a tap opened (the emulated mouseleave)', () => {
    render(<Term term="Steelman" />);
    const trigger = screen.getByRole('button', { name: 'Steelman' });
    fireEvent.click(trigger);
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.pointerLeave(trigger.parentElement!, { pointerType: 'touch' });
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.pointerLeave(trigger.parentElement!, { pointerType: 'mouse' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('the placement resets on close: a reopen is measured from the unshifted spot, not from the old shift', () => {
    vi.stubGlobal('innerWidth', 390);
    // The card's rect follows its own translateX, as in a browser: 300..580 unshifted.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') !== 'tooltip') return new DOMRect();
      const dx = Number(/translateX\((-?[\d.]+)px\)/.exec(this.style.transform)?.[1] ?? 0);
      return { left: 300 + dx, right: 580 + dx, top: 100, bottom: 130, width: 280, height: 30, x: 300 + dx, y: 100, toJSON: () => ({}) } as DOMRect;
    });
    render(<Term term="Crux" />);
    const trigger = screen.getByRole('button', { name: 'Crux' });
    fireEvent.click(trigger);
    expect(screen.getByRole('tooltip').style.transform).toBe('translateX(-198px)');
    fireEvent.click(trigger); // close
    fireEvent.click(trigger); // reopen: must land on the same shift
    expect(screen.getByRole('tooltip').style.transform).toBe('translateX(-198px)');
    vi.unstubAllGlobals(); vi.restoreAllMocks();
  });
});
