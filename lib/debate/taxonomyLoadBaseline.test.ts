// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: loads the committed fixture through a temp .aitriad.json; the AI data is not read

// t/1952 AC3 (phase 0 of the platform separation, t/1931): what loadTaxonomy returns for the AI topic, recorded so a later change to the loader
// (a topic context, a pack path) can be shown to return the same thing. Two files (t/2806): this one runs on the committed fixture in every run; the live
// AI data half is taxonomyLoadBaseline.aipack.test.ts.
//   1. A small committed fixture taxonomy, compared strictly every run: it proves the loader's logic (selectable nodes, supersession, edges).
//   2. The live AI data: taxonomyLoadBaseline.aipack.test.ts.
// Update the record deliberately: UPDATE_TAXONOMY_BASELINE=1 npx vitest run taxonomyLoadBaseline, then review the diff.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTaxonomy, type LoadedTaxonomy } from './taxonomyLoader.js';
import { HERE, UPDATE, idsOf, summarise, readRecord, writeRecord, withEnv } from './__tests__/taxonomyLoadBaselineShared.js';

const MINI_RECORD = path.join(HERE, 'promptParity', 'taxonomy-load-baseline.mini.json');

const FIXTURE_DATA = path.join(HERE, 'promptParity', 'fixtures', 'taxonomy-mini');

function loadFixture(): LoadedTaxonomy {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxonomy-baseline-'));
  try {
    fs.writeFileSync(path.join(root, '.aitriad.json'), JSON.stringify({ data_root: FIXTURE_DATA, taxonomy_dir: 'taxonomy/Origin', conflicts_dir: 'conflicts', debates_dir: 'debates' }));
    return withEnv('AI_TRIAD_DATA_ROOT', undefined, () => loadTaxonomy(root));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

describe('taxonomy load baseline: committed fixture (strict)', () => {
  it('loads the fixture exactly as recorded', () => {
    const t = loadFixture();
    const summary = { ...summarise(t), supersession: { 'acc-intentions-002': t.resolveNode('acc-intentions-002')?.id, 'skp-intentions-002': t.resolveNode('skp-intentions-002')?.id, unknown: t.resolveNode('acc-beliefs-999')?.id ?? null } };
    if (UPDATE) writeRecord(MINI_RECORD, summary);
    expect(summary).toEqual(readRecord(MINI_RECORD));
  });
  it('selectable nodes exclude superseded ones and the selectable edge set drops their edges', () => {
    const t = loadFixture();
    expect(idsOf(t.accelerationist.nodes)).not.toContain('acc-intentions-002');
    expect(t.allNodesById.has('acc-intentions-002')).toBe(true);
    expect(t.edges?.edges).toHaveLength(1);
    expect(t.allEdges?.edges).toHaveLength(2);
  });
});
