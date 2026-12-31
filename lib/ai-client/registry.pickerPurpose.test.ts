// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// picker.purpose contract gate (t/1215, PI decision 8 on t/1189). Runs in verify:config. GREEN arm: the real
// ai-models.json. RED arms: bad-value fixtures on the pure predicate findPickerPurposeViolations.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { findDraftTestViolations, findRetiredModelViolations, currentModelId, resolveModel, findShutdownDateViolations, findShutdownWarnings, findPickerPurposeViolations, PICKER_PURPOSES, type ModelRegistry, type ModelEntry } from './registry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../');
const realRegistry: ModelRegistry = JSON.parse(readFileSync(path.join(REPO_ROOT, 'ai-models.json'), 'utf-8'));

function entry(over: Partial<ModelEntry> & { id: string }): ModelEntry {
  return { apiModelId: 'api', label: 'L', backend: 'gemini', ...over };
}
const reg = (models: ModelEntry[]): ModelRegistry => ({ backends: [], models });
const SRC = { quote: 'provider words', url: 'https://example.com/models' };
const pk = (purpose?: unknown, ...rest: unknown[]) =>
  ({ label: 'X', order: 1, ...(purpose === undefined ? {} : { purpose, purposeSource: rest.length ? rest[0] : SRC }) }) as ModelEntry['picker'];

describe('draft_test contract (t/3869)', () => {
  it('GREEN: the real ai-models.json uses only the two marks', () => {
    expect(findDraftTestViolations(realRegistry)).toEqual([]);
  });

  it('GREEN: passed, untested and no field are all allowed', () => {
    expect(findDraftTestViolations(reg([entry({ id: 'a', draft_test: 'passed' }), entry({ id: 'b', draft_test: 'untested' }), entry({ id: 'c' })]))).toEqual([]);
  });

  it('RED: any other value is flagged', () => {
    const bad = ['yes', true, null, '', 'Passed'].map((value, i) => entry({ id: `m${i}`, ...({ draft_test: value } as object) }));
    expect(findDraftTestViolations(reg(bad))).toHaveLength(bad.length);
  });
});

describe('draft_test allow-list (t/3886)', () => {
  it('is exactly the models the PI allowed (D-344): changing the list is a decision, not an edit', () => {
    const marked = (mark: string) => realRegistry.models.filter(m => m.draft_test === mark).map(m => m.id).sort();
    const hint = 'The models allowed to run Test my draft are decided under D-344 (t/3886); do not add or drop one without a ruling.';
    expect(marked('passed'), hint).toEqual(['claude-sonnet-5-6']);
    expect(marked('untested'), hint).toEqual([
      'claude-fable-5-2', 'claude-opus-5-6', 'gemini-4-carbon', 'gemini-4-neon',
      'moonshot-kimi-k3.1-pro', 'openai-gpt-6.2-astra', 'xai-grok-4-7', 'zai-glm-5-3',
    ]);
  });
});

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

  it('RED: a purpose with no purposeSource, an empty quote, or a non-https link is flagged; a source with no purpose is flagged', () => {
    for (const src of [undefined, null, {}, { quote: '', url: 'https://x.dev/a' }, { quote: 'q', url: 'http://x.dev/a' }, { quote: 'q', url: 'not a url' }, { quote: 'q', url: 'https://a.dev/x ; https://b.dev/y' }, { quote: 'q', url: 'https://a.dev/x ' },{ quote: 'q' }]) {
      const v = findPickerPurposeViolations(reg([entry({ id: 's', picker: pk('fastest', src) })]));
      expect(v, JSON.stringify(src)).toHaveLength(1);
      expect(v[0]).toContain('s: picker.purpose "fastest" has no picker.purposeSource');
    }
    const orphan = { label: 'X', order: 1, purposeSource: SRC } as ModelEntry['picker'];
    expect(findPickerPurposeViolations(reg([entry({ id: 'o', picker: orphan })]))).toEqual(['o: picker.purposeSource without picker.purpose']);
  });

  it('RED: balanced on a backend with no best quality model is flagged; with one it is not', () => {
    const v = findPickerPurposeViolations(reg([entry({ id: 'only-balanced', picker: pk('balanced') })]));
    expect(v).toHaveLength(1);
    expect(v[0]).toContain('only-balanced: "balanced" is a position below');
    expect(findPickerPurposeViolations(reg([
      entry({ id: 'bq', picker: pk('best quality') }), entry({ id: 'bal', picker: pk('balanced') }),
    ]))).toEqual([]);
  });

  it('GREEN: the six t/1215 values, and gemini-4-argon is gone from the registry', () => {
    const got = Object.fromEntries(realRegistry.models.filter((m) => m.picker?.purpose).map((m) => [m.id, m.picker!.purpose]));
    expect(got).toEqual({
      'claude-haiku-5-5': 'fastest', 'claude-sonnet-5-6': 'balanced', 'claude-fable-5-2': 'best quality',
      'gemini-4-carbon': 'best quality', 'openai-gpt-6.2-astra': 'best quality', 'openai-gpt-6.2-sol': 'balanced',
    });
    expect(realRegistry.models.some((m) => m.id === 'gemini-4-argon')).toBe(false);
    for (const m of realRegistry.models) expect(m.picker?.label ?? '', m.id).not.toMatch(/\((?:fastest|best quality|most capable)\b[^)]*\)/i);
  });

  it('t/3373: Sonnet 5.6, Opus 5.6 and Gemini Helium are in the model menu', () => {
    for (const id of ['claude-sonnet-5-6', 'claude-opus-5-6', 'gemini-helium']) {
      expect(realRegistry.models.find((m) => m.id === id)?.picker, id).toBeDefined();
    }
  });

  it('RED: purpose on a model with no picker, or beside the picker, is flagged (picker models only)', () => {
    const v = findPickerPurposeViolations(reg([
      entry({ id: 'nopicker', ...({ purpose: 'fastest' } as object) }),
      entry({ id: 'beside', picker: pk(), ...({ purpose: 'fastest' } as object) }),
    ]));
    expect(v).toHaveLength(2);
    expect(v[0]).toContain('nopicker: "purpose" or "purposeSource" sits on the model');
    expect(v[1]).toContain('beside: "purpose" or "purposeSource" sits on the model');
  });
});

describe('retiredModels contract (t/3872)', () => {
  const registry = realRegistry;

  it('holds for the real registry', () => {
    expect(findRetiredModelViolations(registry)).toEqual([]);
  });

  it('never moves a retired id to another company, and the call resolves to the replacement', () => {
    expect(Object.keys(registry.retiredModels ?? {}).length).toBeGreaterThan(0);
    for (const [from, to] of Object.entries(registry.retiredModels ?? {})) {
      expect(currentModelId(registry, from)).toBe(to);
      expect(resolveModel(registry, from)).toEqual(resolveModel(registry, to));
      expect(resolveModel(registry, to).backend).toBe(resolveModel({ ...registry, retiredModels: {} }, from).backend);
      expect(registry.pricing?.[from] !== undefined || registry.models.some(m => m.id === from)).toBe(true);
    }
  });

  it('refuses a replacement from another company, a missing one, and a default that still names the retired id', () => {
    const bad = (extra: Partial<typeof registry>) => findRetiredModelViolations({ ...registry, ...extra });
    expect(bad({ retiredModels: { 'openai-gpt-4o': 'claude-haiku-4-5' } })[0]).toContain('is claude, not openai');
    expect(bad({ retiredModels: { 'openai-gpt-4o': 'openai-gpt-nope' } })[0]).toContain('not registered');
    expect(bad({ defaults: { openai: 'openai-gpt-4o' } }).join()).toContain('still names it');
  });
});

describe('shutdown_date contract (t/3876)', () => {
  const at = (day: string) => new Date(`${day}T12:00:00Z`);
  const reg = (date: string, retiredModels?: Record<string, string>) =>
    ({ models: [{ id: 'openai-x', apiModelId: 'x', label: 'x', backend: 'openai', shutdown_date: date }], retiredModels });

  it('holds for the real registry', () => {
    expect(findShutdownDateViolations(realRegistry)).toEqual([]);
  });

  it('refuses a value that is not a real day', () => {
    for (const bad of ['Jan 14, 2027', '2027-1-4', '2027-02-30', '']) expect(findShutdownDateViolations(reg(bad))).toHaveLength(1);
    expect(findShutdownDateViolations(reg('2027-01-14'))).toEqual([]);
  });

  it('warns from 60 days ahead, keeps warning after the day, and stops once a replacement is recorded', () => {
    expect(findShutdownWarnings(reg('2027-04-14'), at('2027-02-12'))).toEqual([]);
    expect(findShutdownWarnings(reg('2027-04-14'), at('2027-02-13'))).toEqual(['turns off on 2027-04-14: openai-x']);
    expect(findShutdownWarnings(reg('2027-04-14'), at('2027-05-01'))).toEqual(['turned off on 2027-04-14: openai-x']);
    expect(findShutdownWarnings(reg('2027-04-14', { 'openai-x': 'openai-y' }), at('2027-05-01'))).toEqual([]);
  });
});
