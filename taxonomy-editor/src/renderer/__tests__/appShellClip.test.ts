// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1689 PR C: the app shell's fixed layout boxes end their overflow with `clip`, so no code (scrollIntoView, focus) can scroll them and
// leave a blank band (t/1662, t/1680, t/1663). `overflow: hidden` boxes can still be scrolled programmatically; `clip` cannot. jsdom does not
// apply stylesheets, so pin the source: the LAST overflow declaration of each rule must be clip (a hidden fallback before it is fine).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (name: string) => readFileSync(resolve(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');
const declared = (css: string, selector: string, prop: string): string | undefined => {
  const m = new RegExp(String.raw`(?:^|\n)${selector.replace(/[.#]/g, (c) => `\\${c}`)}\s*\{([^}]*)\}`).exec(css);
  const decls = [...(m?.[1] ?? '').matchAll(new RegExp(String.raw`(?:^|[\s;])${prop}:\s*([^;/]+)`, 'g'))].map((d) => d[1].trim());
  return decls[decls.length - 1];
};
const lastOverflow = (css: string, selector: string): string | undefined => {
  const m = new RegExp(String.raw`(?:^|\n)${selector.replace(/[.#]/g, (c) => `\\${c}`)}\s*\{([^}]*)\}`).exec(css);
  const decls = [...(m?.[1] ?? '').matchAll(/(?:^|[\s;])overflow:\s*([a-z-]+)/g)].map((d) => d[1]);
  return decls[decls.length - 1];
};

describe('the app shell boxes clip, not hide (t/1689)', () => {
  const styles = read('styles.css');
  const app = read('App.css');
  it.each(['#root', '.app', '.app-body'])('%s (styles.css) ends its overflow with clip', (sel) => {
    expect(lastOverflow(styles, sel)).toBe('clip');
  });
  it.each(['.pov-tab-shell', '.tab-column', '.tab-content'])('%s (App.css) ends its overflow with clip', (sel) => {
    expect(lastOverflow(app, sel)).toBe('clip');
  });
  // overflow:hidden made .app-body a scroll container, which zeroes a flex item's automatic minimum size; clip does not. Without min-height: 0 the box
  // grows to its content and the pane below it is no longer constrained, so it stops scrolling (Quality measured 5060px vs 560px, #6513).
  it('.app-body keeps min-height: 0 so a clipped (non-scroll-container) flex item still shrinks', () => {
    expect(declared(styles, '.app-body', 'min-height')).toBe('0');
  });
  it('the helper reads the last declaration, not the first', () => {
    expect(lastOverflow('.x { overflow: hidden; overflow: clip; }', '.x')).toBe('clip');
    expect(lastOverflow('.x { overflow: clip; overflow: hidden; }', '.x')).toBe('hidden');
    expect(lastOverflow('.y { color: red; }', '.y')).toBeUndefined();
  });
});
