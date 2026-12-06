// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1327: the 'Unverified' pill explains itself on hover, keyboard focus and tap; other statuses stay plain labels.

import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AttackStatusPill, UNVERIFIED_EXPLANATION, FAITHFUL_EXPLANATION, MISREPRESENTS_EXPLANATION } from './AttackStatusPill';

const card = () => document.querySelector('.attack-status-card');

describe('AttackStatusPill (t/1327, t/1361)', () => {
  it.each([
    ['Faithful to target', FAITHFUL_EXPLANATION],
    ['Misrepresents target', MISREPRESENTS_EXPLANATION],
  ])('the verdict %s explains itself like Unverified (t/1361)', (status, explanation) => {
    render(<AttackStatusPill status={status} />);
    const btn = screen.getByRole('button', { name: status });
    expect(btn).toHaveAccessibleDescription(explanation);
    expect(card()).toBeNull();
    fireEvent.click(btn);
    expect(card()?.textContent).toBe(explanation);
  });

  it('the verdict explanations say it is an automatic check against what the camp said, and that it can be wrong', () => {
    expect(FAITHFUL_EXPLANATION).toMatch(/^Faithful to target: /);
    // Comp-Linguist p/415#6: the check reads only the camp's last ten assertions, so 'recently', not 'earlier'.
    expect(FAITHFUL_EXPLANATION).toContain('agrees with something that camp actually said recently in this debate.');
    expect(MISREPRESENTS_EXPLANATION).toMatch(/^Misrepresents target: /);
    expect(MISREPRESENTS_EXPLANATION).toContain('found nothing that camp said recently');
    for (const e of [FAITHFUL_EXPLANATION, MISREPRESENTS_EXPLANATION]) expect(e).toContain('The check is automatic and can be wrong.');
  });

  it('a status with no explanation, including an object-prototype key, stays a plain label', () => {
    for (const status of ['Pending', 'toString', 'constructor']) {
      const { unmount } = render(<AttackStatusPill status={status} />);
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.getByText(status)).toBeInTheDocument();
      unmount();
    }
  });

  it('a verdict pill is the shared chip with the pill classes', () => {
    render(<AttackStatusPill status="Misrepresents target" />);
    expect(screen.getByRole('button', { name: 'Misrepresents target' }).className).toBe('explained-chip claim-map-attack-status claim-map-attack-status-btn');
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
