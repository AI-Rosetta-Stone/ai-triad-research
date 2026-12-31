// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2818 (decision t/2803#3): this file reads the real dictionary in the AI data repository, so it is a *.aipack.test.ts: the platform run excludes it, the compatibility run
// includes only it, and an absent data root is a skip, or a failure under AI_TRIAD_REQUIRE_DATA=1. What it expects of the real dictionary is a WARN (t/3844); only a
// dictionary that cannot be read fails. The loader and lint tests work on a small sample dictionary, so no data change can fail them.

import { describe, it, expect, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { describeAiPack } from '../../test-support/aiPackData';
import { expectOfData } from '../../test-support/dataWarning';
import { writeSampleDictionary } from './sampleDictionary';
import { loadDictionary } from './vocabularyBaseline';
import { DictionaryLoader } from '../loader';
import { lintDictionary } from '../lint';
import type { StandardizedTerm, ColloquialTerm } from '../types';

// ── What we expect of the real dictionary (warns) ───────

describeAiPack('the real dictionary', (dataRoot) => {
  const dictionaryDir = path.join(dataRoot, 'dictionary');

  it('still holds the terms the apps name, and keeps its own rules', () => {
    const loader = loadDictionary(dictionaryDir); // throws when the dictionary cannot be read or is empty
    const problems: string[] = [];
    for (const canonical of ['safety_alignment', 'commercial_alignment', 'alignment_compliance', 'autonomy_machine', 'bias_systemic', 'fairness_procedural']) {
      if (!loader.getStandardized(canonical)) problems.push(`standardized term ${canonical} is missing`);
    }
    for (const colloquial of ['alignment', 'risk', 'safety', 'autonomy', 'bias', 'fairness']) {
      if (!loader.getColloquial(colloquial)) problems.push(`colloquial term ${colloquial} is missing`);
    }
    // Floors, not exact counts (t/2818): the dictionary had 69 and 39 terms on 2026-12-22.
    if (loader.listStandardized().length < 32) problems.push(`only ${loader.listStandardized().length} standardized terms (32 expected at least)`);
    if (loader.listColloquial().length < 14) problems.push(`only ${loader.listColloquial().length} colloquial terms (14 expected at least)`);
    const alignment = loader.getStandardized('safety_alignment');
    if (alignment && (alignment.display_form !== 'alignment (safety)' || alignment.coinage_status !== 'accepted')) {
      problems.push(`safety_alignment is shown as "${alignment.display_form}" and is ${alignment.coinage_status}`);
    }
    const nodeIds = new Set(loader.listStandardized().flatMap(t => t.used_by_nodes));
    problems.push(...lintDictionary(loader, nodeIds).map(v => `${v.file}: ${v.message}`));
    expectOfData('The dictionary is not what the tests expect', problems);
  });
});

// ── Loader tests ────────────────────────────────────────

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
