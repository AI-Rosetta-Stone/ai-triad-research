// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1191: the glossary Term opens on hover (after a delay), keyboard focus and tap; stays open over the card; closes on Escape,
// leaving and a tap outside; an unknown term is plain text. Plus the glossary data's shape.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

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
    fireEvent.mouseEnter(trigger.parentElement!);
    act(() => { vi.advanceTimersByTime(HOVER_DELAY_MS - 1); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => { vi.advanceTimersByTime(2); });
    expect(screen.getByRole('tooltip').textContent).toBe(STEELMAN.tooltip);
    expect(trigger.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
  });

  it('a quick pass over the text never opens it', () => {
    render(<Term term="Steelman" />);
    const wrap = screen.getByRole('button').parentElement!;
    fireEvent.mouseEnter(wrap);
    fireEvent.mouseLeave(wrap);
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
    fireEvent.mouseEnter(tip.parentElement!); // the card is inside the same wrapper: no close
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
