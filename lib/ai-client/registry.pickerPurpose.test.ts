// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// picker.purpose contract gate (t/1215, PI decision 8 on t/1189). Runs in verify:config. GREEN arm: the real
// ai-models.json. RED arms: bad-value fixtures on the pure predicate findPickerPurposeViolations.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { findPickerPurposeViolations, PICKER_PURPOSES, type ModelRegistry, type ModelEntry } from './registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../');
const realRegistry: ModelRegistry = JSON.parse(readFileSync(path.join(REPO_ROOT, 'ai-models.json'), 'utf-8'));

function entry(over: Partial<ModelEntry> & { id: string }): ModelEntry {
  return { apiModelId: 'api', label: 'L', backend: 'gemini', ...over };
}
const reg = (models: ModelEntry[]): ModelRegistry => ({ backends: [], models });
const pk = (purpose?: unknown) => ({ label: 'X', order: 1, ...(purpose === undefined ? {} : { purpose }) }) as ModelEntry['picker'];

describe('picker.purpose contract (t/1215)', () => {
  it('the enum is exactly fastest | balanced | best quality', () => {
    expect([...PICKER_PURPOSES]).toEqual(['fastest', 'balanced', 'best quality']);
  });

  it('GREEN: the real ai-models.json satisfies the contract', () => {
    expect(findPickerPurposeViolations(realRegistry)).toEqual([]);
  });

  it('GREEN: purpose is optional; one fastest and one best quality per backend, balanced any number of times', () => {
    const r = reg([
      entry({ id: 'a1', picker: pk() }),
      entry({ id: 'a2', picker: pk('fastest') }),
      entry({ id: 'a3', picker: pk('best quality') }),
      entry({ id: 'a4', picker: pk('balanced') }),
      entry({ id: 'a5', picker: pk('balanced') }),
      entry({ id: 'b1', backend: 'claude', picker: pk('fastest') }),
      entry({ id: 'b2', backend: 'claude', picker: pk('best quality') }),
    ]);
    expect(findPickerPurposeViolations(r)).toEqual([]);
  });

  it('RED: a value outside the enum is flagged (bad-value fixture)', () => {
    for (const bad of ['Fastest', 'cheap', 'best', '', 3, null, ['fastest']]) {
      const v = findPickerPurposeViolations(reg([entry({ id: 'x', picker: pk(bad) })]));
      expect(v, JSON.stringify(bad)).toHaveLength(1);
      expect(v[0]).toContain('x: picker.purpose');
    }
  });

  it('RED: a second fastest, or a second best quality, on one backend is flagged; another backend is not', () => {
    const v = findPickerPurposeViolations(reg([
      entry({ id: 'a', picker: pk('fastest') }),
      entry({ id: 'b', picker: pk('fastest') }),
      entry({ id: 'c', picker: pk('best quality') }),
      entry({ id: 'd', picker: pk('best quality') }),
      entry({ id: 'e', backend: 'claude', picker: pk('fastest') }),
    ]));
    expect(v).toHaveLength(2);
    expect(v[0]).toContain('b: second "fastest" model on backend "gemini" (first: a)');
    expect(v[1]).toContain('d: second "best quality"');
  });

  it('RED: purpose on a model with no picker, or beside the picker, is flagged (picker models only)', () => {
    const v = findPickerPurposeViolations(reg([
      entry({ id: 'nopicker', ...({ purpose: 'fastest' } as object) }),
      entry({ id: 'beside', picker: pk(), ...({ purpose: 'fastest' } as object) }),
    ]));
    expect(v).toHaveLength(2);
    expect(v[0]).toContain('nopicker: "purpose" sits on the model');
    expect(v[1]).toContain('beside: "purpose" sits on the model');
  });
});
