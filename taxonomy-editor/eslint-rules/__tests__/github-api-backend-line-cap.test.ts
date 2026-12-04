// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1137 (Cohesion P0-9): src/server/storage/githubAPIBackend.ts is a justified standing exception to the 1,500-line
// ceiling (t/1688), but an exemption with no cap lets it grow unnoticed. The config now caps it at 5,534 lines. This
// test fails if the cap is removed or raised, or if the file grows past it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ESLint } from 'eslint';

const ROOT = resolve(__dirname, '../..');
const FILE = resolve(ROOT, 'src/server/storage/githubAPIBackend.ts');
const CAP = 5534;

describe('githubAPIBackend.ts max-lines cap (t/1137)', () => {
  it('is capped in the ESLint config, not switched off', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const config = await eslint.calculateConfigForFile(FILE) as { rules?: Record<string, unknown> };
    const rule = config.rules?.['max-lines'] as [string | number, { max: number; skipBlankLines: boolean; skipComments: boolean }] | undefined;
    expect(rule).toBeDefined();
    expect([2, 'error']).toContain(rule![0]);
    expect(rule![1].max).toBeLessThanOrEqual(CAP);
    expect(rule![1].skipBlankLines).toBe(false);
    expect(rule![1].skipComments).toBe(false);
  }, 60_000); // loading the full flat config takes a few seconds

  it('has not grown past the cap', () => {
    const text = readFileSync(FILE, 'utf8');
    const lines = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
    expect(lines).toBeLessThanOrEqual(CAP);
  });
});
