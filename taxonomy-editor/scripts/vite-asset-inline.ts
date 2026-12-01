// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/943: the CSP is `font-src 'self'`, which refuses data: URLs. Vite inlines any asset under
// build.assetsInlineLimit (4096 bytes) as a data: URI, and @fontsource's smallest subsets
// (jetbrains-mono cyrillic-ext, ~2 KB) fell under it, so every page logged a font-src block and the
// fallback font rendered. Fonts are always emitted as files; other assets keep Vite's default.
const FONT_FILE = /\.(woff2?|ttf|otf|eot)(\?.*)?$/i;

/** Returning false tells Vite never to inline; undefined defers to the default size limit. */
export function assetsInlineLimit(file: string, _content: Buffer): boolean | undefined {
  return FONT_FILE.test(file) ? false : undefined;
}
