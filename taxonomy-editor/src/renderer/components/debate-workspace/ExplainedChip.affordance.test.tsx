// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1376 (Design p/409#29): every explainer chip shows that it explains itself. jsdom does not apply CSS, so the rule is
// pinned from AttackStatusPill.css (as ChatScroll.test.tsx does), and the component test checks every chip carries the
// class the rule targets.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { AttackStatusPill, ExplainedChip } from './AttackStatusPill';

const raw = readFileSync(join(import.meta.dirname, 'AttackStatusPill.css'), 'utf8');

/** Comment-free CSS as `selector { body }` pairs. */
function rules(): { sel: string; body: string }[] {
  let css = raw;
  for (let start = css.indexOf('/*'); start !== -1; start = css.indexOf('/*')) {
    const end = css.indexOf('*/', start);
    css = css.slice(0, start) + css.slice(end + 2);
  }
  return css.split('}').map(chunk => {
    const open = chunk.indexOf('{');
    return { sel: chunk.slice(0, open).trim(), body: chunk.slice(open + 1) };
  }).filter(r => r.sel);
}
/** Every declaration block whose selector list is exactly `sel`, joined. */
const rule = (sel: string): string => rules().filter(r => r.sel === sel).map(r => r.body).join(';');

describe('explainer chip affordance (t/1376)', () => {
  it('a dotted underline, always visible, offset 3px; the cursor stays help', () => {
    const chip = rule('.explained-chip');
    expect(chip).toContain('text-decoration: underline dotted');
    expect(chip).toContain('text-underline-offset: 3px');
    expect(chip).toContain('cursor: help');
    expect(chip).not.toContain('pointer');
  });

  it('a tap target of at least 24 x 24 CSS px', () => {
    const chip = rule('.explained-chip');
    expect(chip).toContain('min-width: 24px');
    expect(chip).toContain('min-height: 24px');
  });

  it('hover takes border and text to the primary text colour, with tokens only', () => {
    const hover = rule('.explained-chip:hover');
    expect(hover).toContain('color: var(--text-primary)');
    expect(hover).toContain('border-color: var(--text-primary)');
    expect(hover).not.toMatch(/#[0-9a-f]{3,6}|rgb/i);
  });

  it('only the attack pills are flex-centred (flex would trim the leading space in a move chip target span)', () => {
    expect(rule('.explained-chip.claim-map-attack-status-btn')).toContain('display: inline-flex');
    expect(rule('.explained-chip')).not.toContain('display');
  });

  it('every chip carries the class the rule targets: Unverified, both verdicts, and any ExplainedChip', () => {
    for (const status of ['Unverified', 'Faithful to target', 'Misrepresents target']) {
      const { unmount } = render(<AttackStatusPill status={status} />);
      expect(screen.getByRole('button', { name: status }).classList.contains('explained-chip')).toBe(true);
      unmount();
    }
    render(<ExplainedChip explanation="x" className="sh-move-chip">DISTINGUISH</ExplainedChip>);
    expect(screen.getByRole('button', { name: 'DISTINGUISH' }).classList.contains('explained-chip')).toBe(true);
  });
});
