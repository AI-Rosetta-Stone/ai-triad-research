// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2552 (Design t/2460): --color-moderator is text (the Moderator speaker label), so in every theme it reaches WCAG AA 4.5:1 on the page and on the card surfaces.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const css = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));

const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const themes = ['light', 'dark', 'bkc', 'harvard'] as const;
const blockOf = (name: string): string => {
  const start = css.indexOf(`[data-theme="${name}"] {`);
  return css.slice(start, css.indexOf('\n}', start));
};
const token = (block: string, name: string): string => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(block)?.[1] ?? '';

describe('--color-moderator contrast (t/2552)', () => {
  it.each(themes)('%s: at least 4.5:1 on bg-primary, bg-secondary and bg-tertiary', (name) => {
    const block = blockOf(name);
    const mod = token(block, 'color-moderator');
    expect(mod).not.toBe('');
    for (const surface of ['bg-primary', 'bg-secondary', 'bg-tertiary']) {
      expect(ratio(mod, token(block, surface)), `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
