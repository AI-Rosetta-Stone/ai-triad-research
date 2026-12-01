// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/227: both arms of the px font-size check. Run with `node --test scripts/check-px-font-size.test.mjs`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPxFontSizes } from './check-px-font-size.mjs';

test('flags px font-size in CSS, not rem, tokens or other px properties', () => {
  const css = ['.a { font-size: 13px; }', '.b { font-size: 0.8125rem; }', '.c { font-size: var(--text-sm); }', '.d { padding: 13px; }', '.e { font-size:9.5px }'].join('\n');
  assert.deepEqual(findPxFontSizes('components/x/X.css', css).map((f) => f.line), [1, 5]);
});

test('flags numeric and px-string inline fontSize in TS/TSX, not rem strings or tokens', () => {
  const tsx = [
    "const s = { fontSize: 13 };",
    "const t = { fontSize: '12px' };",
    "<div style={{ fontSize: '0.75rem' }} />",
    "<div style={{ fontSize: 'var(--text-sm)' }} />",
    "<Foo fontSize={11} />",
    "const u = { fontSize: 1.5 + 'rem' };",
  ].join('\n');
  assert.deepEqual(findPxFontSizes('components/x/X.tsx', tsx).map((f) => f.line), [1, 2, 5]);
});

test('SVG text sizes, allowlisted files and px-font-ok lines are not flagged', () => {
  assert.deepEqual(findPxFontSizes('components/x/Chart.tsx', '<text x={1} y={2} fontSize={9}>a</text>'), []);
  assert.deepEqual(findPxFontSizes('components/shared/TerminalPanel.tsx', 'fontSize: 13,'), []);
  assert.deepEqual(findPxFontSizes('components/x/X.css', '.a { font-size: 13px; } /* px-font-ok: matches the canvas */'), []);
});
