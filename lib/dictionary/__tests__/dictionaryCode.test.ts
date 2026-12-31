// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The DictionaryLoader and lintDictionary over a small sample dictionary (t/3844, t/3850). What is expected of the real dictionary is in dictionary.aipack.test.ts.

import { describe, it, expect, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DictionaryLoader } from '../loader';
import { lintDictionary } from '../lint';
import { writeSampleDictionary } from './sampleDictionary';

const sampleDir = writeSampleDictionary();
afterAll(() => fs.rmSync(path.dirname(sampleDir), { recursive: true, force: true }));

describe('DictionaryLoader', () => {
  const dictionaryDir = sampleDir;

  it('loads version', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const version = loader.getVersion();
    expect(version.schema_version).toBe('1.0.0');
  });

  it('returns null for non-existent standardized term', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    expect(loader.getStandardized('nonexistent')).toBeNull();
  });

  it('returns null for non-existent colloquial term', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    expect(loader.getColloquial('nonexistent')).toBeNull();
  });

  it('loads a known standardized term', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const term = loader.getStandardized('safety_alignment');
    expect(term).not.toBeNull();
    expect(term!.canonical_form).toBe('safety_alignment');
    expect(term!.display_form).toBe('alignment (safety)');
    expect(term!.coinage_status).toBe('accepted');
  });

  it('loads a known colloquial term', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const term = loader.getColloquial('alignment');
    expect(term).not.toBeNull();
    expect(term!.colloquial_term).toBe('alignment');
    expect(term!.status).toBe('do_not_use_bare');
    expect(term!.resolves_to.length).toBeGreaterThanOrEqual(2);
  });

  it('lists all standardized terms', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const canonicals = loader.listStandardized().map(t => t.canonical_form);
    expect(canonicals).toHaveLength(8);
    expect(canonicals).toContain('safety_alignment');
  });

  it('lists all colloquial terms', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    expect(loader.listColloquial().map(t => t.colloquial_term).sort()).toEqual(['alignment', 'governance', 'risk', 'safety']);
  });

  it('returns populated canonical form set', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const set = loader.getCanonicalFormSet();
    expect(set.size).toBe(8);
    expect(set.has('safety_alignment')).toBe(true);
  });

  it('returns populated display form map', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const map = loader.getDisplayFormMap();
    expect(map.size).toBe(8);
    expect(map.get('safety_alignment')).toBe('alignment (safety)');
  });

  it('invalidates cache and reloads', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    loader.getVersion();
    loader.invalidateCache();
    const version = loader.getVersion();
    expect(version.schema_version).toBe('1.0.0');
  });
});

// ── Lint tests ──────────────────────────────────────────

describe('lintDictionary', () => {
  const dictionaryDir = sampleDir;

  it('populated dictionary produces no violations', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const violations = lintDictionary(loader);
    expect(violations).toEqual([]);
  });

  it('populated dictionary with taxonomy node set produces no constraint-2 violations', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const terms = loader.listStandardized();
    const allNodeIds = new Set(terms.flatMap(t => t.used_by_nodes));
    const violations = lintDictionary(loader, allNodeIds);
    expect(violations).toEqual([]);
  });

  it('respects constraint filter', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const violations = lintDictionary(loader, undefined, { constraints: [1] });
    expect(violations).toEqual([]);
  });
});
