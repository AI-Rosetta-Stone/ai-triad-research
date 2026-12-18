// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/2222 (PA t/2202#11, TL p/35#553): the fixed file names of a pack's taxonomy directory are ONE list (RESERVED_TAXONOMY_FILES), and the manifest validator
// refuses a camp, situations or policy file that takes one. Three guards keep the list honest: its shape, its comparison with the Python embedder's SKIP_FILES, and a scan
// of the code that fails when a new fixed name is opened in a taxonomy directory and is not on the list.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_MANIFEST, RESERVED_TAXONOMY_FILES, isReservedTaxonomyFile, parseTopicManifestResult } from './index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const names = RESERVED_TAXONOMY_FILES.map((f) => f.name);

describe('RESERVED_TAXONOMY_FILES', () => {
  it('has a name and a one-line description for each entry, no duplicate in any case, and is frozen', () => {
    expect(names.length).toBeGreaterThanOrEqual(20);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    for (const f of RESERVED_TAXONOMY_FILES) { expect(f.what.length, f.name).toBeGreaterThan(10); expect(f.what, f.name).not.toContain('\n'); }
    expect(Object.isFrozen(RESERVED_TAXONOMY_FILES)).toBe(true);
  });

  it('does not hold a name the manifest itself gives: the camp files, the situations files and policy_actions.json stay available', () => {
    for (const n of ['policy_actions.json', 'situations.json', 'cross-cutting.json', 'accelerationist.json', 'safetyist.json', 'skeptic.json', 'topic.json']) expect(isReservedTaxonomyFile(n), n).toBe(false);
  });

  it('every name is itself a valid file name for the manifest (otherwise the rule would be dead for it), apart from the one that is a directory', () => {
    for (const n of names.filter((x) => x !== 'synthetic')) {
      const m = structuredClone(BUILTIN_AI_MANIFEST) as { camps: { taxonomyFile: string }[] };
      m.camps[0].taxonomyFile = n;
      const r = parseTopicManifestResult(m);
      expect(r.ok, n).toBe(false);
      if (!r.ok) expect(r.issues[0].code, n).toBe('taxonomy_file_reserved');
    }
  });

  it('isReservedTaxonomyFile ignores case and only matches the whole name', () => {
    expect(isReservedTaxonomyFile('EDGES.JSON')).toBe(true);
    expect(isReservedTaxonomyFile('Entities.Json')).toBe(true);
    expect(isReservedTaxonomyFile('edges.json.bak')).toBe(false);
    expect(isReservedTaxonomyFile('my-edges.json')).toBe(false);
    expect(isReservedTaxonomyFile('')).toBe(false);
  });

  it('the AI pack\'s own manifest stays valid', () => { expect(parseTopicManifestResult(BUILTIN_AI_MANIFEST).ok).toBe(true); });
});

describe('the list against the Python embedder\'s SKIP_FILES (scripts/embed_taxonomy.py)', () => {
  const py = fs.readFileSync(path.join(REPO, 'scripts', 'embed_taxonomy.py'), 'utf8');
  const m = /^SKIP_FILES\s*=\s*\{([^}]*)\}/m.exec(py);
  const skip = m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];

  /** In the embedder's list and deliberately NOT reserved: the manifest names the policy file (modules.policyActions.file). */
  const IN_PYTHON_ONLY = ['policy_actions.json'];
  /** Reserved and NOT in the embedder's list: the embedder never reads or writes them, so it has no reason to skip them. */
  const IN_LIST_ONLY = [
    'edge_discovery_log.json', 'entity_embeddings.json', 'synthetic', 'entities.json', 'entity_mentions.json', 'organizations.json', 'organization_edges.json',
    'organization_stance_claims.json', 'source_index.json', 'sources-index.json', 'similarity-cache.json', 'source_evidence_index.json', 'pov-tag-proposals.json', 'aggregated-cruxes.json', 'cc-to-sit-mapping.json',
  ];

  it('the embedder\'s SKIP_FILES was found', () => { expect(skip.length).toBeGreaterThanOrEqual(7); });

  it('every name the embedder skips is reserved, except the policy file the manifest names', () => {
    expect(skip.filter((n) => !isReservedTaxonomyFile(n))).toEqual(IN_PYTHON_ONLY);
  });

  it('every reserved name the embedder does not skip is one of the listed ones, so a new difference is a decision', () => {
    const lower = new Set(skip.map((n) => n.toLowerCase()));
    expect(names.filter((n) => !lower.has(n.toLowerCase())).sort()).toEqual([...IN_LIST_ONLY].sort());
  });
});

describe('a new fixed file name opened in a taxonomy directory must be on the list (drift scan)', () => {
  /** Names the code opens in a taxonomy directory that are NOT platform-fixed: the manifest names them (camp files, situations files, the policy file) or they are not a pack file. */
  const MANIFEST_NAMED = new Set(['situations.json', 'cross-cutting.json', 'policy_actions.json', 'accelerationist.json', 'safetyist.json', 'skeptic.json']);
  /** Files other than the pack's own taxonomy files that happen to be joined with a variable called like one. Each line says why. */
  const NOT_A_TAXONOMY_FILE: Record<string, string> = {};

  function trackedSources(): string[] {
    const out = execFileSync('git', ['-C', REPO, 'ls-files', '--', 'lib', 'taxonomy-editor/src', 'scripts/AITriad', 'scripts/*.mjs'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    return out.split('\n').filter((f) => /\.(ts|tsx|mjs|ps1|psm1)$/.test(f) && !/\.test\.[a-z]+$/.test(f) && !/(^|\/)(__tests__|__fixtures__|node_modules)\//.test(f) && !f.endsWith('/lib/topic/schema.ts'));
  }

  /** `<taxonomy dir variable>, 'name.json'` (TypeScript path.join) and `$TaxDir 'name.json'` / `$TaxonomyDir 'name.json'` (PowerShell Join-Path). */
  const TS = /(?:taxonomyDir|activeTaxonomyDir|taxDir|\btax)\b[A-Za-z_.]*\s*,\s*'([A-Za-z0-9_-]+\.json)'/g;
  const PS = /\$(?:TaxonomyDir|TaxDir|TaxonomyOrigin)\b\)?\s+'([A-Za-z0-9_-]+\.json)'/gi;

  it('every .json name joined to a taxonomy directory in the code is reserved or named by the manifest', () => {
    const found = new Map<string, string[]>();
    for (const rel of trackedSources()) {
      const text = fs.readFileSync(path.join(REPO, rel), 'utf8');
      for (const re of [TS, PS]) for (const m of text.matchAll(re)) (found.get(m[1]) ?? found.set(m[1], []).get(m[1])!).push(rel);
    }
    expect(found.size, 'the scan must see the code (a changed pattern or folder would otherwise pass for free)').toBeGreaterThan(8);
    const unknown = [...found.entries()].filter(([n]) => !isReservedTaxonomyFile(n) && !MANIFEST_NAMED.has(n) && !(n in NOT_A_TAXONOMY_FILE)).map(([n, files]) => `${n} (${[...new Set(files)].slice(0, 3).join(', ')})`);
    expect(unknown, 'a fixed file name the code opens in a taxonomy directory: add it to RESERVED_TAXONOMY_FILES in lib/topic/schema.ts (and a shared vector), or to MANIFEST_NAMED here if the manifest names it').toEqual([]);
  });

  it('the scan can find a name: it sees edges.json and entities.json, which are on the list', () => {
    const text = "const p = path.join(taxonomyDir, 'edges.json'); const q = path.join(activeTaxonomyDir, 'entities.json');";
    expect([...text.matchAll(TS)].map((m) => m[1])).toEqual(['edges.json', 'entities.json']);
    expect([...'Join-Path $TaxonomyDir \'new_thing.json\''.matchAll(PS)].map((m) => m[1])).toEqual(['new_thing.json']);
  });
});
