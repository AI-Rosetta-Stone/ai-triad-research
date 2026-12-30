// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2495 (Design t/2495#3): the New Debate topic box is a styled input, not the browser's default monospace textarea: inset text, body font, the field border token and
// a focus ring; no manual resize (the box sizes itself). New Op-Ed's own auto-growing box gets the same no-resize.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const css = readFileSync(join(__dirname, 'NewDebateDialog.css'), 'utf8');
const rule = (sel: string) => { const i = css.indexOf(`\n${sel} {`); if (i < 0) throw new Error(sel); return css.slice(css.indexOf('{', i) + 1, css.indexOf('}', i)); };

describe('the New Debate topic box (t/2495)', () => {
  it('has inner padding, the body font and the field border token', () => {
    const r = rule('.ndd-topic-primary');
    expect(r).toContain('padding: var(--sp-2) var(--sp-3)');
    expect(r).toContain('font-family: inherit');
    expect(r).toContain('border: 1px solid var(--input-border)');
    expect(r).not.toContain('var(--border-color');
  });
  it('shows a focus ring and a muted placeholder', () => {
    expect(rule('.ndd-topic-primary:focus')).toContain('outline: 2px solid var(--focus-ring)');
    expect(rule('.ndd-topic-primary::placeholder')).toContain('var(--text-muted)');
  });
  it('the dialog\'s .ndd-input uses the field border token too', () => {
    expect(rule('.ndd-input')).toContain('var(--input-border)');
  });
  it('both auto-growing textareas turn the manual resize off', () => {
    for (const f of ['debate/AutoGrowTextarea.tsx', 'opeds/NewOpEdDialog.tsx']) {
      expect(readFileSync(join(__dirname, '..', f), 'utf8'), f).toContain("el.style.resize = 'none'");
    }
  });
});
