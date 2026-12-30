// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/3838: what PowerShell's built-in AI wording holds must be accepted by the pack's wording check, so it can be written into a pack.

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORDING_SLOTS, WordingFileSchema } from './wording.js';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'AITriad', 'Private', 'AIWordingFallback.ps1');

function fallback(): Record<string, unknown> | undefined {
  const command = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; . '${SCRIPT.replaceAll("'", "''")}'; Get-AIWordingFallback -EndOfLine "\`n" | ConvertTo-Json -Compress -Depth 10`;
  try {
    return JSON.parse(execFileSync('pwsh', ['-NoProfile', '-Command', command], { encoding: 'utf8', windowsHide: true })) as Record<string, unknown>;
  } catch (err) {
    if (process.env.CI) throw err; // CI has pwsh: a failure there is real
    console.warn(`WARN wording.psFallback: skipped, pwsh could not read AIWordingFallback.ps1 (${String(err).slice(0, 200)})`);
    return undefined;
  }
}

const slots = fallback();

describe.skipIf(slots === undefined)("the PowerShell AI wording fallback and the pack's wording check", () => {
  // `keys: 'camps'` slots are keyed by the manifest's camps, so there is no fixed list to check them against.
  const keyed = WORDING_SLOTS.flatMap((s) => (s.kind === 'byKey' && Array.isArray(s.keys) && slots?.[s.id] !== undefined ? [{ id: s.id, keys: s.keys as readonly string[] }] : []));

  it('covers the worked examples', () => {
    expect(keyed.map((s) => s.id)).toContain('workedExamples');
  });

  it.each(keyed)('knows every key the fallback holds for $id', ({ id, keys }) => {
    expect(Object.keys(slots![id] as Record<string, unknown>).filter((k) => !keys.includes(k))).toEqual([]);
  });

  it('accepts every slot the fallback holds', () => {
    const parsed = WordingFileSchema.safeParse({ wordingFormat: 1, slots });
    expect(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)).toEqual([]);
  });
});
