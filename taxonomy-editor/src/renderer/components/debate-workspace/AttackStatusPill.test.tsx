// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1327: the 'Unverified' pill explains itself on hover, keyboard focus and tap; other statuses stay plain labels.

import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AttackStatusPill, UNVERIFIED_EXPLANATION } from './AttackStatusPill';

const card = () => document.querySelector('.attack-status-card');

describe('AttackStatusPill (t/1327)', () => {
  it('a verdict status stays a plain label with no button and no card', () => {
    render(<AttackStatusPill status="Faithful to target" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Faithful to target')).toBeInTheDocument();
  });

  it('Unverified is a focusable button described by the explanation, with no card until used', () => {
    render(<AttackStatusPill status="Unverified" />);
    const btn = screen.getByRole('button', { name: 'Unverified' });
    expect(btn).toHaveAccessibleDescription(UNVERIFIED_EXPLANATION);
    expect(card()).toBeNull();
  });

  it('says what is unchecked and what to take from it, and is not about sources', () => {
    expect(UNVERIFIED_EXPLANATION).toContain('nothing has checked whether this attack fairly describes the position it targets');
    expect(UNVERIFIED_EXPLANATION).toContain('debater’s framing');
    expect(UNVERIFIED_EXPLANATION).not.toMatch(/source/i);
  });

  it('hover shows the card and leaving hides it', () => {
    render(<AttackStatusPill status="Unverified" />);
    const btn = screen.getByRole('button', { name: 'Unverified' });
    fireEvent.mouseEnter(btn);
    expect(card()?.textContent).toBe(UNVERIFIED_EXPLANATION);
    fireEvent.mouseLeave(btn);
    expect(card()).toBeNull();
  });

  it('keyboard focus shows the card and blur hides it', () => {
    render(<AttackStatusPill status="Unverified" />);
    const btn = screen.getByRole('button', { name: 'Unverified' });
    fireEvent.focus(btn);
    expect(card()).not.toBeNull();
    fireEvent.blur(btn);
    expect(card()).toBeNull();
  });

  it('a tap toggles the card (no hover on touch); a press elsewhere closes it', () => {
    render(<AttackStatusPill status="Unverified" />);
    const btn = screen.getByRole('button', { name: 'Unverified' });
    fireEvent.click(btn);
    expect(card()).not.toBeNull();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    fireEvent.mouseDown(document.body);
    expect(card()).toBeNull();
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(card()).toBeNull();
  });

  it('Esc closes the card even while the pill still has focus, and it comes back on the next focus', () => {
    render(<AttackStatusPill status="Unverified" />);
    const btn = screen.getByRole('button', { name: 'Unverified' });
    fireEvent.focus(btn);
    expect(card()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(card()).toBeNull();
    fireEvent.blur(btn);
    fireEvent.focus(btn);
    expect(card()).not.toBeNull();
  });
});
