// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The live AI data half of the taxonomy load baseline (t/1952; split out in t/2806). Compared strictly only when the checked-out data is at the commit the
// record was taken at. Update the record deliberately: UPDATE_TAXONOMY_BASELINE=1 npx vitest run taxonomyLoadBaseline, then review the diff.
import { it, expect } from 'vitest';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describeAiPack } from '../test-support/aiPackData.js';
import { loadTaxonomy, resolveRepoRoot } from './taxonomyLoader.js';
import { HERE, UPDATE, idsOf, summarise, readRecord, writeRecord, withEnv, type TaxonomySummary } from './__tests__/taxonomyLoadBaselineShared.js';

const LIVE_RECORD = path.join(HERE, 'promptParity', 'taxonomy-load-baseline.live.json');

function dataCommit(dataRoot: string): string | null {
  try { return execFileSync('git', ['-C', dataRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}

describeAiPack('taxonomy load baseline: live AI data (strict at the recorded data commit, structural elsewhere)', (dataRoot) => {
  const repoRoot = resolveRepoRoot(HERE);
  // Load from the root the helper found: in a worktree the loader's own resolution can land on a different, empty folder.
  const load = () => withEnv('AI_TRIAD_DATA_ROOT', dataRoot, () => loadTaxonomy(repoRoot));

  it('loads, with three non-empty camps, unique ids and ids that carry their camp prefix', () => {
    const t = load();
    const prefix = { accelerationist: 'acc-', safetyist: 'saf-', skeptic: 'skp-' } as const;
    const all: string[] = [];
    for (const [camp, p] of Object.entries(prefix)) {
      const ids = idsOf(t[camp as keyof typeof prefix].nodes);
      expect(ids.length, camp).toBeGreaterThan(0);
      expect(ids.every(id => id.startsWith(p)), `${camp} ids carry ${p}`).toBe(true);
      all.push(...ids);
    }
    expect(new Set(all).size).toBe(all.length);
  });

  it('equals the record when the data is at the commit the record was taken at; otherwise logs recorded vs current', () => {
    const commit = dataCommit(dataRoot);
    const summary = summarise(load());
    if (UPDATE) { writeRecord(LIVE_RECORD, { dataCommit: commit, summary }); return; }
    const record = readRecord(LIVE_RECORD) as { dataCommit: string | null; summary: TaxonomySummary };
    expect(record, 'a live record is committed').not.toBeNull();
    if (commit !== null && commit === record.dataCommit) { expect(summary).toEqual(record.summary); return; }
    const counts = (s: TaxonomySummary) => `acc ${s.camps.accelerationist.count}, saf ${s.camps.safetyist.count}, skp ${s.camps.skeptic.count}, sit ${s.situations.count}`;
    console.warn(`[taxonomy baseline] data is at ${commit ?? 'an unknown commit'}, the record was taken at ${record.dataCommit}: strict compare skipped. recorded: ${counts(record.summary)}; current: ${counts(summary)}`);
    expect(Object.keys(summary.camps)).toEqual(Object.keys(record.summary.camps));
  });
});
