// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2818 (decision t/2803#3): the DictionaryLoader and lintDictionary tests read the real dictionary in the AI data repository, so they are a *.aipack.test.ts:
// the platform run excludes them, the compatibility run includes only them, and an absent data root is a skip, or a failure under AI_TRIAD_REQUIRE_DATA=1.
// Moved out of dictionary.test.ts, which keeps the tests that need no data.

import { it, expect } from 'vitest';
import path from 'path';
import { describeAiPack } from '../../test-support/aiPackData';
import { DictionaryLoader } from '../loader';
import { lintDictionary } from '../lint';
import type { StandardizedTerm, ColloquialTerm } from '../types';

// ── Loader tests ────────────────────────────────────────

describeAiPack('DictionaryLoader', (dataRoot) => {
  const dictionaryDir = path.join(dataRoot, 'dictionary');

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
    const terms = loader.listStandardized();
    expect(terms.length).toBeGreaterThanOrEqual(32); // the dictionary has grown (69 on 2026-12-22); a floor, not an exact count (t/2818)
    const canonicals = terms.map(t => t.canonical_form);
    expect(canonicals).toContain('safety_alignment');
    expect(canonicals).toContain('commercial_alignment');
    expect(canonicals).toContain('alignment_compliance');
    expect(canonicals).toContain('autonomy_machine');
    expect(canonicals).toContain('bias_systemic');
    expect(canonicals).toContain('fairness_procedural');
  });

  it('lists all colloquial terms', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const terms = loader.listColloquial();
    expect(terms.length).toBeGreaterThanOrEqual(14); // grown to 39 on 2026-12-22 (t/2818)
    const colloquials = terms.map(t => t.colloquial_term);
    expect(colloquials).toContain('alignment');
    expect(colloquials).toContain('risk');
    expect(colloquials).toContain('safety');
    expect(colloquials).toContain('autonomy');
    expect(colloquials).toContain('bias');
    expect(colloquials).toContain('fairness');
  });

  it('returns populated canonical form set', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const set = loader.getCanonicalFormSet();
    expect(set.size).toBeGreaterThanOrEqual(32);
    expect(set.has('safety_alignment')).toBe(true);
  });

  it('returns populated display form map', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const map = loader.getDisplayFormMap();
    expect(map.size).toBeGreaterThanOrEqual(32);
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

describeAiPack('lintDictionary', (dataRoot) => {
  const dictionaryDir = path.join(dataRoot, 'dictionary');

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
