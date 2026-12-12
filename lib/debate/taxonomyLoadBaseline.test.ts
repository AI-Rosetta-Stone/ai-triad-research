// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952 AC3 (phase 0 of the platform separation, t/1931): what loadTaxonomy returns for the AI topic, recorded so a later change to the loader
// (a topic context, a pack path) can be shown to return the same thing.
//   1. A small committed fixture taxonomy, compared strictly every run: it proves the loader's logic (selectable nodes, supersession, edges).
//   2. The live AI data, compared strictly only when the checked-out ai-triad-data is at the commit the record was taken at. CI checks the data out
//      at its current HEAD, which moves several times an hour, so a record of live counts is a snapshot of one commit, not a pin. At any other
//      commit the test checks the structural invariants and logs the recorded and current counts.
// Update a record deliberately: UPDATE_TAXONOMY_BASELINE=1 npx vitest run taxonomyLoadBaseline, then review the diff.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadTaxonomy, resolveDataRoot, resolveRepoRoot, type LoadedTaxonomy } from './taxonomyLoader.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DATA = path.join(HERE, 'promptParity', 'fixtures', 'taxonomy-mini');
const MINI_RECORD = path.join(HERE, 'promptParity', 'taxonomy-load-baseline.mini.json');
const LIVE_RECORD = path.join(HERE, 'promptParity', 'taxonomy-load-baseline.live.json');
const UPDATE = process.env.UPDATE_TAXONOMY_BASELINE === '1';

const sha = (ids: string[]): string => crypto.createHash('sha256').update([...ids].sort().join('\n')).digest('hex');
const idsOf = (nodes: { id: string }[]): string[] => nodes.map(n => n.id).sort();

export interface TaxonomySummary {
  camps: Record<string, { count: number; idsSha256: string }>;
  situations: { count: number; idsSha256: string };
  allNodesById: number;
  edges: { selectable: number; all: number };
  policyIds: string[];
  embeddings: number;
  prefixesByCamp: Record<string, string[]>;
}

function summarise(t: LoadedTaxonomy): TaxonomySummary {
  const camp = (nodes: { id: string }[]) => ({ count: nodes.length, idsSha256: sha(idsOf(nodes)) });
  const prefixes = (nodes: { id: string }[]) => [...new Set(nodes.map(n => n.id.split('-').slice(0, 2).join('-')))].sort();
  return {
    camps: { accelerationist: camp(t.accelerationist.nodes), safetyist: camp(t.safetyist.nodes), skeptic: camp(t.skeptic.nodes) },
    situations: camp(t.situations.nodes),
    allNodesById: t.allNodesById.size,
    edges: { selectable: t.edges?.edges.length ?? 0, all: t.allEdges?.edges.length ?? 0 },
    policyIds: t.policyRegistry.map(p => p.id).sort(),
    embeddings: Object.keys(t.embeddings).length,
    prefixesByCamp: { accelerationist: prefixes(t.accelerationist.nodes), safetyist: prefixes(t.safetyist.nodes), skeptic: prefixes(t.skeptic.nodes) },
  };
}

function withEnv<T>(name: string, value: string | undefined, fn: () => T): T {
  const before = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
}

/** loadTaxonomy reads `.aitriad.json` at a repo root; a temporary root points it at the fixture. */
function loadFixture(): LoadedTaxonomy {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxonomy-baseline-'));
  try {
    fs.writeFileSync(path.join(root, '.aitriad.json'), JSON.stringify({ data_root: FIXTURE_DATA, taxonomy_dir: 'taxonomy/Origin', conflicts_dir: 'conflicts', debates_dir: 'debates' }));
    return withEnv('AI_TRIAD_DATA_ROOT', undefined, () => loadTaxonomy(root));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const readRecord = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const writeRecord = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');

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

function dataCommit(dataRoot: string): string | null {
  try { return execFileSync('git', ['-C', dataRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}

describe('taxonomy load baseline: live AI data (strict at the recorded data commit, structural elsewhere)', () => {
  let repoRoot: string | null = null;
  let dataRoot: string | null = null;
  try {
    repoRoot = resolveRepoRoot(HERE);
    dataRoot = resolveDataRoot(repoRoot);
    // a data root that exists but holds no taxonomy (a scratch worktree) counts as no data
    if (!fs.existsSync(path.join(dataRoot, 'taxonomy', 'Origin', 'accelerationist.json'))) dataRoot = null;
  } catch { dataRoot = null; /* no data in this environment: reported below */ }

  it('loads, with three non-empty camps, unique ids and ids that carry their camp prefix', () => {
    if (!repoRoot || !dataRoot) { console.warn('[taxonomy baseline] no data root in this environment; the live check was skipped'); return; }
    const t = loadTaxonomy(repoRoot);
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
    if (!repoRoot || !dataRoot) return;
    const commit = dataCommit(dataRoot);
    const summary = summarise(loadTaxonomy(repoRoot));
    if (UPDATE) { writeRecord(LIVE_RECORD, { dataCommit: commit, summary }); return; }
    const record = readRecord(LIVE_RECORD) as { dataCommit: string | null; summary: TaxonomySummary };
    expect(record, 'a live record is committed').not.toBeNull();
    if (commit !== null && commit === record.dataCommit) { expect(summary).toEqual(record.summary); return; }
    const counts = (s: TaxonomySummary) => `acc ${s.camps.accelerationist.count}, saf ${s.camps.safetyist.count}, skp ${s.camps.skeptic.count}, sit ${s.situations.count}`;
    console.warn(`[taxonomy baseline] data is at ${commit ?? 'an unknown commit'}, the record was taken at ${record.dataCommit}: strict compare skipped. recorded: ${counts(record.summary)}; current: ${counts(summary)}`);
    expect(Object.keys(summary.camps)).toEqual(Object.keys(record.summary.camps));
  });
});
