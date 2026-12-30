// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3757 (PI): "opens in a new window" has one icon, OpenWindowIcon. A text glyph for it (⧉, ↗, ↙, in any spelling) in
// renderer code is a second icon. Comments may still name the glyphs.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const GLYPH = /[⧉↗↙]|\\u(?:29c9|2197|2199)|&#(?:10697|8599|8601);|&#x(?:29c9|2197|2199);|&(?:nearr|swarr);/i;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__snapshots__' || entry.name === 'node_modules' ? [] : sources(path);
    return /\.(tsx?|css)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

/** Block comments and whole-line or trailing `//` comments removed, line numbers kept. */
const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, '')).replace(/(^|\s)\/\/.*$/gm, '$1');

describe('one open-in-new-window icon (t/3757)', () => {
  it('finds no text glyph for it in renderer code', () => {
    const found = sources(ROOT).flatMap(path => withoutComments(readFileSync(path, 'utf-8')).split('\n')
      .flatMap((line, i) => (GLYPH.test(line) ? [`${relative(ROOT, path)}:${i + 1}: ${line.trim()}`] : [])));
    expect(found, 'use OpenWindowIcon (components/shared/OpenWindowIcon.tsx)').toEqual([]);
  });

  it('catches the glyph however it is spelled', () => {
    for (const spelled of ['⧉', '↗', "'\\u2197'", "{'\\u29C9'}", '&#8599;']) expect(spelled).toMatch(GLYPH);
  });
});
