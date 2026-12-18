// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2498 / t/2519 pin (Quality p/57#999): the Debate tab's 'You' speaker takes the one --color-user token, never a literal colour.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

// t/2555: POVER_LABELS moved verbatim from DebateTab.tsx to debateDetailShared.ts (DebateTab split by concern).
const src = fs.readFileSync(path.join(__dirname, 'debateDetailShared.ts'), 'utf8').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
const start = src.indexOf('const POVER_LABELS');
const block = src.slice(start, src.indexOf('};', start));

describe("the Debate tab's 'You' speaker colour", () => {
  it('is the --color-user token', () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain("user: { label: 'You', color: 'var(--color-user)' }");
  });

  it('is not a literal colour', () => {
    const userLine = block.split('\n').find((l) => l.trim().startsWith('user:')) ?? '';
    expect(userLine).not.toMatch(/#[0-9a-fA-F]{3,8}|rgb\(/);
  });
});
