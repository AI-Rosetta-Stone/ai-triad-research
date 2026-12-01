// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { assetsInlineLimit } from '../vite-asset-inline';

// t/943: CSP font-src 'self' blocks data: fonts, so fonts must never be inlined whatever their size.
describe('assetsInlineLimit', () => {
  const tiny = Buffer.alloc(2028);
  it.each([
    '/n/jetbrains-mono-cyrillic-ext-wght-normal.woff2',
    '/n/a.woff',
    '/n/a.ttf',
    '/n/a.otf',
    '/n/a.eot?#iefix',
    '/n/A.WOFF2',
  ])('never inlines the font %s', (file) => {
    expect(assetsInlineLimit(file, tiny)).toBe(false);
  });

  it('defers to the default size limit for other assets', () => {
    expect(assetsInlineLimit('/n/icon.svg', tiny)).toBeUndefined();
    expect(assetsInlineLimit('/n/pic.png', tiny)).toBeUndefined();
  });
});
