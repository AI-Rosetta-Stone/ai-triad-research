// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2757: camp rules draw `var(--camp-color)` / `var(--camp-tint)`, which the token-contrast gate cannot resolve. A camp takes any palette slot, so this measures
// the two pairs those rules draw for every slot in all four themes: the slot colour on its tint, and the theme's --bg-primary text on the slot colour as a fill.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAMP_SLOTS } from './campColors';

const lf = (text: string): string => text.split('\r\n').join('\n');
const styles = lf(readFileSync(join(__dirname, '..', 'styles.css'), 'utf8'));
const palette = lf(readFileSync(join(__dirname, 'campPalette.css'), 'utf8'));

const THEMES = ['light', 'dark', 'bkc', 'harvard'] as const;

function themeBlock(css: string, theme: string): string {
  const start = css.search(new RegExp(String.raw`^\[data-theme="${theme}"\]\s*\{`, 'm'));
  expect(start, `the ${theme} block exists`).toBeGreaterThanOrEqual(0);
  const rest = css.slice(start);
  return rest.slice(0, rest.indexOf('\n}\n'));
}

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
function hexOf(block: string, name: string): Rgb {
  const hex = block.match(new RegExp(String.raw`${name}:\s*(#[0-9a-fA-F]{6})\b`))?.[1];
  expect(hex, name).toBeDefined();
  return rgb(hex as string);
}
/** A tint is either a literal or `color-mix(in srgb, var(--camp-X) N%, var(--bg-…))`. */
function tintOf(p: string, s: string, slot: string): Rgb {
  const mix = p.match(new RegExp(String.raw`--camp-${slot}-bg:\s*color-mix\(in srgb, var\(--camp-${slot}\) (\d+)%, var\((--bg-[a-z]+)\)\)`));
  if (!mix) return hexOf(p, `--camp-${slot}-bg`);
  const share = Number(mix[1]) / 100;
  const base = hexOf(s, mix[2]);
  return hexOf(p, `--camp-${slot}`).map((c, i) => c * share + base[i] * (1 - share)) as Rgb;
}
const luminance = (c: Rgb): number => {
  const [r, g, b] = c.map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Pairs already below 4.5:1, recorded rather than recoloured here. Empty: every slot passes. */
const EXCEPTIONS: readonly string[] = [];

describe('camp palette contrast (t/2757)', () => {
  it('every slot reads at 4.5:1 on its tint and under --bg-primary text, in every theme', () => {
    const below: string[] = [];
    for (const theme of THEMES) {
      const s = themeBlock(styles, theme);
      const p = themeBlock(palette, theme);
      for (const slot of CAMP_SLOTS) {
        const color = hexOf(p, `--camp-${slot}`);
        const onTint = ratio(color, tintOf(p, s, slot));
        const onFill = ratio(hexOf(s, '--bg-primary'), color);
        if (onTint < 4.5) below.push(`${theme} ${slot} on tint ${onTint.toFixed(2)}`);
        if (onFill < 4.5) below.push(`${theme} ${slot} fill ${onFill.toFixed(2)}`);
      }
    }
    expect(below.filter(b => !EXCEPTIONS.includes(b))).toEqual([]);
  });
});
