// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1419 (from t/1402): every soul states exactly one falsification bet, and the Safetyist's is the PI's
// D-45 wording verbatim (t/1379#13), so deleting or editing it turns the suite red.
// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const soulDocsDir = resolve(dirname(fileURLToPath(import.meta.url)), 'soul-docs');
const BET = 'Falsification bet';

const D45_SAFETYIST_BET =
  'Falsification bet (stated honestly): if independent evaluators come to verify what a deployed frontier model is pursuing, ' +
  'and to predict how it behaves when conditions change, well enough that serious misbehaviour is caught and rolled back ' +
  'before it causes irreversible harm, then the verification gap this position rests on has closed, and that would count ' +
  'against its call for precaution beyond ordinary safety engineering.';

function stance(file: string): string[] {
  return JSON.parse(readFileSync(resolve(soulDocsDir, file), 'utf-8')).epistemic_stance as string[];
}
const soulFiles = readdirSync(soulDocsDir).filter(f => f.endsWith('.soul.json')).sort();

describe('soul falsification bets', () => {
  it('finds the soul files', () => {
    expect(soulFiles.length).toBeGreaterThanOrEqual(5);
  });

  it.each(soulFiles)('%s has exactly one epistemic_stance entry starting "Falsification bet"', file => {
    expect(stance(file).filter(s => s.startsWith(BET))).toHaveLength(1);
  });

  it('safetyist.soul.json carries the D-45 wording verbatim', () => {
    expect(stance('safetyist.soul.json').filter(s => s.startsWith(BET))).toEqual([D45_SAFETYIST_BET]);
  });

  it('safetyist.soul.md carries the same wording as a bullet', () => {
    const md = readFileSync(resolve(soulDocsDir, 'safetyist.soul.md'), 'utf-8');
    expect(md.split(/\r?\n/)).toContain('- ' + D45_SAFETYIST_BET);
  });
});
