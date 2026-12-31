// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What the vocabulary checks warn about and what they fail on (t/3842), over small files the tests write (t/3850). The checks on the real data are in
// vocabulary-lint-ci.aipack.test.ts.

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CAMP_FILES, loadDictionary, readBaseline, reportCampCount, reportDictionaryRules, reportUnknownNodeIds } from './vocabularyBaseline';

describe('vocabulary baseline: what warns and what fails', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function tempDir(files: Record<string, unknown>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocab-'));
    made.push(dir);
    for (const [name, body] of Object.entries(files)) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
    }
    return dir;
  }

  const dictionary = {
    'dictionary/schema/version.json': { schema_version: '1.0.0' },
    'dictionary/standardized/a.json': { $schema_version: '1.0.0', canonical_form: 'safety_alignment', display_form: 'safety (alignment)' },
    'dictionary/colloquial/safety.json': { $schema_version: '1.0.0', colloquial_term: 'safety', status: 'do_not_use_bare', resolves_to: [] },
  };
  const camp = { 'accelerationist.json': { nodes: [{ id: 'acc-beliefs-001', description: 'Safety slows progress.' }] } };
  const dirsOf = (files: Record<string, unknown>): [string, string] => {
    const dir = tempDir(files);
    return [dir, path.join(dir, 'dictionary')];
  };

  it('warns, in the log and as a GitHub annotation, when a count differs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    for (const baseline of [0, 5]) {
      expect(reportCampCount(...dirsOf({ ...dictionary, ...camp }), 'accelerationist.json', baseline)).toBe(1);
    }
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('1 bare-term violation(s) in accelerationist.json, baseline 0');
    expect(warn.mock.calls[0][0]).toContain('acc-beliefs-001');
    expect(log.mock.calls[0][0]).toMatch(/^::warning title=.*::1 bare-term.*%0A.*acc-beliefs-001[^\n]*$/);
  });

  it('does not warn when the count equals the baseline', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(reportCampCount(...dirsOf({ ...dictionary, ...camp }), 'accelerationist.json', 1)).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  const term = (canonical: string, extra: Record<string, unknown> = {}) =>
    ({ $schema_version: '1.0.0', canonical_form: canonical, display_form: canonical, used_by_nodes: [], coinage_status: 'proposed', ...extra });
  const allCamps = Object.fromEntries([...CAMP_FILES, 'situations.json'].map((file, i) => [file, { nodes: [{ id: `n-${i}` }] }]));

  it('still catches each kind of broken dictionary rule, and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = {
      'dictionary/schema/version.json': { schema_version: '1.0.0' },
      'dictionary/standardized/a.json': term('a', { display_form: 'same' }),
      'dictionary/standardized/b.json': term('b', { display_form: 'same', coinage_status: 'accepted' }),
      'dictionary/colloquial/safety.json': { $schema_version: '1.0.0', colloquial_term: 'safety', status: 'do_not_use_bare', resolves_to: [{ standardized_term: 'absent' }] },
    };
    const found = reportDictionaryRules(path.join(tempDir(broken), 'dictionary'));
    expect([...new Set(found.map(v => v.constraint_id))].sort()).toEqual([1, 3, 7]);
    expect(warn.mock.calls[0][0]).toContain('3 dictionary rule violation(s)');
    // Rule 8, the schema version, is refused while the entry is read, so it fails like any other unreadable entry.
    const oldSchema = { ...dictionary, 'dictionary/standardized/a.json': term('a', { $schema_version: '0.9.0' }) };
    expect(() => reportDictionaryRules(path.join(tempDir(oldSchema), 'dictionary'))).toThrow();
  });

  it('still catches a used_by_nodes id that names no node, and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const files = { ...dictionary, ...allCamps, 'dictionary/standardized/a.json': term('a', { used_by_nodes: ['n-0', 'n-3', 'gone'] }) };
    expect(reportUnknownNodeIds(...dirsOf(files)).map(v => v.violation_text)).toEqual(['gone']);
    expect(warn.mock.calls[0][0]).toContain('gone');
    const { 'situations.json': _situations, ...noSituations } = files;
    expect(() => reportUnknownNodeIds(...dirsOf(noSituations))).toThrow();
  });

  it('fails when the data cannot be read', () => {
    for (const files of [{}, { 'accelerationist.json': '{' }, { 'accelerationist.json': { nodes: [] } }]) {
      expect(() => reportCampCount(...dirsOf({ ...dictionary, ...files }), 'accelerationist.json', 1)).toThrow();
    }
  });

  it('fails when the dictionary cannot be read', () => {
    const { 'dictionary/colloquial/safety.json': _colloquial, ...noColloquial } = dictionary;
    for (const files of [{}, noColloquial, { ...dictionary, 'dictionary/colloquial/safety.json': '{' }]) {
      const dir = path.join(tempDir(files), 'dictionary');
      expect(() => loadDictionary(dir)).toThrow();
    }
  });

  it('fails when the baseline cannot be read, or does not name exactly the three camp files', () => {
    const three = { 'accelerationist.json': 1, 'safetyist.json': 2, 'skeptic.json': 3 };
    const read = (body: unknown) => readBaseline(path.join(tempDir({ 'b.json': body }), 'b.json'));
    expect(read(three)).toEqual(three);
    for (const body of ['{', { 'accelerationist.json': 1 }, { ...three, 'situations.json': 4 }, { ...three, 'skeptic.json': '3' }]) {
      expect(() => read(body)).toThrow();
    }
    expect(() => readBaseline(path.join(tempDir({}), 'absent.json'))).toThrow();
  });
});
