// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: writes its own temp .aitriad.json and data folder; the AI data is not read

// t/2171 (PI D-158: one site hosts several topics): loadTaxonomyAt takes the data root as an argument and reads no environment variable and no
// .aitriad.json, so two roots can be loaded in one process with AI_TRIAD_DATA_ROOT pointing at a third.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTaxonomy, loadTaxonomyAt, DEFAULT_TAXONOMY_SUBDIR } from './taxonomyLoader.js';

let tmp: string;
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;
const node = (id: string) => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [] });

function makeRoot(name: string, accId: string, subdir = DEFAULT_TAXONOMY_SUBDIR): string {
  const dataRoot = path.join(tmp, name);
  const dir = path.join(dataRoot, subdir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'accelerationist.json'), JSON.stringify({ nodes: [node(accId)] }));
  return dataRoot;
}

beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taxload-at-')); });
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
});

describe('loadTaxonomyAt', () => {
  it('loads the root it is given, ignoring AI_TRIAD_DATA_ROOT, and two roots stay separate', () => {
    const a = makeRoot('topic-a', 'acc-beliefs-001');
    const b = makeRoot('topic-b', 'acc-beliefs-777');
    const decoy = makeRoot('decoy', 'acc-beliefs-999');
    process.env.AI_TRIAD_DATA_ROOT = decoy;
    expect(loadTaxonomyAt(a).accelerationist.nodes.map(n => n.id)).toEqual(['acc-beliefs-001']);
    expect(loadTaxonomyAt(b).accelerationist.nodes.map(n => n.id)).toEqual(['acc-beliefs-777']);
  });
  it('reads no .aitriad.json: a root with none loads', () => {
    const a = makeRoot('no-config', 'acc-beliefs-002');
    expect(fs.existsSync(path.join(a, '.aitriad.json'))).toBe(false);
    expect(() => loadTaxonomyAt(a)).not.toThrow();
  });
  it('takes the taxonomy subfolder as an optional second argument', () => {
    const a = makeRoot('custom', 'acc-beliefs-003', 'tax/Other');
    expect(loadTaxonomyAt(a, 'tax/Other').accelerationist.nodes).toHaveLength(1);
    expect(loadTaxonomyAt(a).accelerationist.nodes).toHaveLength(0);
  });
  it('resolves a relative data root against the working directory', () => {
    const a = makeRoot('rel-root', 'acc-beliefs-005');
    expect(loadTaxonomyAt(path.relative(process.cwd(), a)).accelerationist.nodes.map(n => n.id)).toEqual(['acc-beliefs-005']);
  });
  it('the default subfolder is taxonomy/Origin', () => {
    expect(DEFAULT_TAXONOMY_SUBDIR).toBe('taxonomy/Origin');
    const a = makeRoot('default-sub', 'acc-beliefs-006', 'taxonomy/Origin');
    expect(loadTaxonomyAt(a).accelerationist.nodes).toHaveLength(1);
  });
  it('loadTaxonomy still takes its folder from .aitriad.json taxonomy_dir', () => {
    const dataRoot = makeRoot('cfg-folder', 'acc-beliefs-007', 'elsewhere/Tax');
    const repo = path.join(tmp, 'repo-cfg');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, '.aitriad.json'), JSON.stringify({ data_root: dataRoot, taxonomy_dir: 'elsewhere/Tax' }));
    delete process.env.AI_TRIAD_DATA_ROOT;
    expect(loadTaxonomy(repo).accelerationist.nodes.map(n => n.id)).toEqual(['acc-beliefs-007']);
  });
  it('gives the same result as loadTaxonomy for the same folder', () => {
    const dataRoot = makeRoot('same', 'acc-beliefs-004');
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, '.aitriad.json'), JSON.stringify({ data_root: dataRoot, taxonomy_dir: DEFAULT_TAXONOMY_SUBDIR }));
    delete process.env.AI_TRIAD_DATA_ROOT;
    const viaRepo = loadTaxonomy(repo);
    const viaRoot = loadTaxonomyAt(dataRoot);
    expect(viaRoot.accelerationist).toEqual(viaRepo.accelerationist);
    expect([...viaRoot.allNodesById.keys()]).toEqual([...viaRepo.allNodesById.keys()]);
  });
});
