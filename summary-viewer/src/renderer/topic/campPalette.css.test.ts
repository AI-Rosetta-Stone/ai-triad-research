// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2762: the palette is this app's own static copy (Design's I6 colour rule, t/2740#2: a camp's on-screen
// colour is a palette slot, never its manifest hex). These tests pin that the palette copies the colour and
// tint values styles.css already uses for the AI topic's three camps in every theme — so an AI-topic summary
// renders exactly what it renders today — and that the two new slots meet WCAG AA normal text on each theme's
// own surfaces.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const stylesCss = readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8');
const paletteCss = readFileSync(path.resolve(__dirname, 'campPalette.css'), 'utf8');

const THEMES: Array<{ name: string; sel: string }> = [
  { name: 'light', sel: ':root' },
  { name: 'dark', sel: '[data-theme="dark"]' },
  { name: 'bkc', sel: '[data-theme="bkc"]' },
];

function block(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`${esc}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no block for ${selector}`);
  return m[1];
}

function token(cssBlock: string, name: string): string | undefined {
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(cssBlock);
  return m ? m[1].trim() : undefined;
}

/** The value styles.css gives a token in a theme, following the inheritance the themes actually use:
 *  the dark theme names no --color-acc/saf/skp of its own, so it takes the :root values. */
function stylesValue(name: string, themeSel: string): string {
  const v = token(block(stylesCss, themeSel), name) ?? token(block(stylesCss, ':root'), name);
  if (v === undefined) throw new Error(`styles.css has no --${name} for ${themeSel}`);
  return v.toLowerCase().replace(/\s+/g, '');
}

function hexLum(hex: string): number {
  const h = hex.replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const ch = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const r = ch(parseInt(n.slice(0, 2), 16) / 255);
  const g = ch(parseInt(n.slice(2, 4), 16) / 255);
  const b = ch(parseInt(n.slice(4, 6), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [l1, l2] = [hexLum(a), hexLum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

describe('campPalette.css copies styles.css for the AI topic camps', () => {
  for (const theme of THEMES) {
    const palette = block(paletteCss, theme.sel);
    it(`theme ${theme.name}: the three camp colours are the values styles.css already uses`, () => {
      expect(token(palette, 'camp-orange')?.toLowerCase()).toBe(stylesValue('color-acc', theme.sel).toLowerCase());
      expect(token(palette, 'camp-blue')?.toLowerCase()).toBe(stylesValue('color-saf', theme.sel).toLowerCase());
      expect(token(palette, 'camp-purple')?.toLowerCase()).toBe(stylesValue('color-skp', theme.sel).toLowerCase());
    });
    it(`theme ${theme.name}: the three camp tints are the values styles.css already uses`, () => {
      expect(token(palette, 'camp-orange-bg')?.replace(/\s+/g, '')).toBe(stylesValue('bg-acc', theme.sel).replace(/\s+/g, ''));
      expect(token(palette, 'camp-blue-bg')?.replace(/\s+/g, '')).toBe(stylesValue('bg-saf', theme.sel).replace(/\s+/g, ''));
      expect(token(palette, 'camp-purple-bg')?.replace(/\s+/g, '')).toBe(stylesValue('bg-skp', theme.sel).replace(/\s+/g, ''));
    });
    it(`theme ${theme.name}: every slot defines both a colour and a tint`, () => {
      for (const slot of ['orange', 'blue', 'purple', 'rose', 'olive']) {
        expect(token(palette, `camp-${slot}`), `--camp-${slot}`).toBeDefined();
        expect(token(palette, `camp-${slot}-bg`), `--camp-${slot}-bg`).toBeDefined();
      }
    });
    it(`theme ${theme.name}: the new slots meet WCAG AA normal text on the theme's own surfaces`, () => {
      const primary = stylesValue('bg-primary', theme.sel);
      const secondary = stylesValue('bg-secondary', theme.sel);
      for (const slot of ['rose', 'olive']) {
        const hex = token(palette, `camp-${slot}`)!;
        expect(contrast(hex, primary), `${slot} on --bg-primary`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(hex, secondary), `${slot} on --bg-secondary`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});