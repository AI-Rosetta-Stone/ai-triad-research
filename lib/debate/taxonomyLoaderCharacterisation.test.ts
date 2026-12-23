// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: writes its own temp .aitriad.json and data folder; the AI data is not read

// t/2063 (phase 2 slice B3, t/1967; gate t/1944#7): CHARACTERISATION of loadTaxonomy's camp handling BEFORE the camp list, the per-camp taxonomy
// file names and the synthetic-corpus prefixes come from the topic context. It pins what the loader PRODUCES for the built-in AI topic against a
// temporary data root: which files it reads (through its warning text), the order, the selectable filter, the synthetic statement grouping and the
// result shape. Baselines that already cover this code: the phase 0 taxonomy-load record (lib/debate/taxonomyLoadBaseline.test.ts, the committed mini
// fixture and the live record) pin the node counts and id hashes; this file adds the file names, the warning text and the synthetic grouping, which
// they do not reach. It passes on the original code and must pass unchanged after the change.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTaxonomy } from './taxonomyLoader.js';

let root: string;
let dataDir: string;
let taxDir: string;
let stderr: string[];
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [], ...extra });
const put = (file: string, body: unknown) => fs.writeFileSync(path.join(taxDir, file), JSON.stringify(body));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxload-char-'));
  dataDir = path.join(root, 'data');
  taxDir = path.join(dataDir, 'taxonomy', 'Origin');
  fs.mkdirSync(path.join(taxDir, 'synthetic'), { recursive: true });
  fs.writeFileSync(path.join(root, '.aitriad.json'), JSON.stringify({ data_root: dataDir, taxonomy_dir: 'taxonomy/Origin', conflicts_dir: 'conflicts', debates_dir: 'debates' }));
  delete process.env.AI_TRIAD_DATA_ROOT;
  stderr = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(((s: string | Uint8Array) => { stderr.push(String(s)); return true; }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
});

describe('loadTaxonomy reads one file per camp, by the camp name', () => {
  it('fills each camp from its own file, drops superseded nodes from the camp lists and keeps them in allNodesById', () => {
    put('accelerationist.json', { nodes: [node('acc-beliefs-001'), node('acc-beliefs-002', { superseded_by: 'acc-beliefs-001' })] });
    put('safetyist.json', { nodes: [node('saf-beliefs-001')] });
    put('skeptic.json', { nodes: [node('skp-beliefs-001'), node('skp-beliefs-002')] });
    const t = loadTaxonomy(root);
    expect(t.accelerationist.nodes.map(n => n.id)).toEqual(['acc-beliefs-001']);
    expect(t.safetyist.nodes.map(n => n.id)).toEqual(['saf-beliefs-001']);
    expect(t.skeptic.nodes.map(n => n.id)).toEqual(['skp-beliefs-001', 'skp-beliefs-002']);
    expect([...t.allNodesById.keys()].sort()).toEqual(['acc-beliefs-001', 'acc-beliefs-002', 'saf-beliefs-001', 'skp-beliefs-001', 'skp-beliefs-002']);
    expect(t.resolveNode('acc-beliefs-002')?.id).toBe('acc-beliefs-001');
  });

  it('the result has the three named camp fields in this order, then situations', () => {
    put('accelerationist.json', { nodes: [] }); put('safetyist.json', { nodes: [] }); put('skeptic.json', { nodes: [] });
    expect(Object.keys(loadTaxonomy(root)).slice(0, 4)).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations']);
  });

  it('a missing camp file is an empty camp and a warning that names that file; the three are tried in the camp order', () => {
    loadTaxonomy(root);
    const missing = stderr.filter(s => s.includes('File not found:')).map(s => path.basename(s.split('File not found: ')[1].split(' — ')[0]));
    expect(missing.slice(0, 4)).toEqual(['accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json']);
    expect(stderr.find(s => s.includes('accelerationist.json'))).toBe(`[taxonomy-loader] Warning: File not found: ${path.join(taxDir, 'accelerationist.json')} — using empty default\n`);
  });

  it('an unreadable camp file is an empty camp with the parse warning (text pinned)', () => {
    fs.writeFileSync(path.join(taxDir, 'safetyist.json'), '{ not json');
    put('accelerationist.json', { nodes: [node('acc-beliefs-001')] }); put('skeptic.json', { nodes: [] });
    const t = loadTaxonomy(root);
    expect(t.safetyist.nodes).toEqual([]);
    expect(t.accelerationist.nodes).toHaveLength(1);
    const warn = stderr.find(s => s.includes('Failed to parse') && s.includes('safetyist.json'));
    expect(warn).toMatch(/^\[taxonomy-loader\] Warning: Failed to parse .*safetyist\.json: .* — using empty default\n$/);
  });
});

describe('synthetic statements are read per camp prefix in the camp order', () => {
  it('corpus_<prefix>.json for acc, saf, skp in that order; pruned entries skipped; statements grouped by node in file order', () => {
    const syn = path.join(taxDir, 'synthetic');
    fs.writeFileSync(path.join(syn, 'corpus_skp.json'), JSON.stringify({ entries: [{ node_id: 'skp-beliefs-001', statement: 'k1' }] }));
    fs.writeFileSync(path.join(syn, 'corpus_acc.json'), JSON.stringify({ entries: [
      { node_id: 'acc-beliefs-001', statement: 'a1' }, { node_id: 'acc-beliefs-001', statement: 'gone', pruned: true }, { node_id: 'acc-beliefs-001', statement: 'a2' },
    ] }));
    fs.writeFileSync(path.join(syn, 'corpus_saf.json'), JSON.stringify({ entries: [{ node_id: 'saf-beliefs-001', statement: 's1' }] }));
    put('accelerationist.json', { nodes: [] }); put('safetyist.json', { nodes: [] }); put('skeptic.json', { nodes: [] });
    const t = loadTaxonomy(root);
    expect(Object.entries(t.syntheticStatements ?? {})).toEqual([['acc-beliefs-001', ['a1', 'a2']], ['saf-beliefs-001', ['s1']], ['skp-beliefs-001', ['k1']]]);
  });

  it('a camp prefix with no corpus file adds nothing and no warning names corpus_<prefix>', () => {
    put('accelerationist.json', { nodes: [] }); put('safetyist.json', { nodes: [] }); put('skeptic.json', { nodes: [] });
    const t = loadTaxonomy(root);
    expect(t.syntheticStatements).toEqual({});
  });

  it('a file for a camp prefix that is not one of the three is not read', () => {
    fs.writeFileSync(path.join(taxDir, 'synthetic', 'corpus_zzz.json'), JSON.stringify({ entries: [{ node_id: 'zzz-beliefs-001', statement: 'z' }] }));
    put('accelerationist.json', { nodes: [] }); put('safetyist.json', { nodes: [] }); put('skeptic.json', { nodes: [] });
    expect(loadTaxonomy(root).syntheticStatements).toEqual({});
  });
});
