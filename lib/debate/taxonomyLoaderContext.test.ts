// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2063 (phase 2 slice B3, t/1967; gate t/1944#7): the CONTEXT-SWAP test for the taxonomy loader. loadTaxonomyIn must read the camp files, the situations
// file and the synthetic corpus prefixes from the context it is given, not the built-in AI names. taxonomyLoaderCharacterisation.test.ts pins that the
// built-in AI topic loads as before; this file proves the read is real, and pins the shape of the result (the new per-camp view is NOT enumerable).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { loadTaxonomy, loadTaxonomyIn, campTaxonomies } from './taxonomyLoader.js';

let root: string;
let taxDir: string;
let stderr: string[];
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;
const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [], ...extra });
const put = (file: string, body: unknown) => fs.writeFileSync(path.join(taxDir, file), JSON.stringify(body));

/** Two camps, other keys, other prefixes, other file names, another situations file. */
function otherTopic() {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const camp = m.camps[0];
  m.camps = [
    { ...camp, key: 'pro', prefix: 'pro', label: 'Pro', shortLabel: 'Pro', taxonomyFile: 'pro-camp.json', persona: 'personas/pro.soul.json' },
    { ...camp, key: 'con', prefix: 'con', label: 'Con', shortLabel: 'Con', taxonomyFile: 'con-camp.json', persona: 'personas/con.soul.json', color: '#112233' },
  ] as unknown as TopicManifest['camps'];
  (m.situations as { file: string }).file = 'situations-x.json';
  return createTopicContext(m, { packRoot: '<other-test>' });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxload-ctx-'));
  const dataDir = path.join(root, 'data');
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

describe('loadTaxonomyIn follows the context it is given', () => {
  it('reads each camp from the file the manifest names, the situations from the manifest file, and the synthetic corpus per camp prefix', () => {
    put('pro-camp.json', { nodes: [node('pro-beliefs-001'), node('pro-beliefs-002', { superseded_by: 'pro-beliefs-001' })] });
    put('con-camp.json', { nodes: [node('con-beliefs-001')] });
    put('situations-x.json', { nodes: [{ id: 'sit-001', label: 'S', description: 'd', interpretations: {}, linked_nodes: [], conflict_ids: [] }] });
    fs.writeFileSync(path.join(taxDir, 'synthetic', 'corpus_pro.json'), JSON.stringify({ entries: [{ node_id: 'pro-beliefs-001', statement: 'p1' }] }));
    fs.writeFileSync(path.join(taxDir, 'synthetic', 'corpus_acc.json'), JSON.stringify({ entries: [{ node_id: 'acc-beliefs-001', statement: 'built-in prefix is not read' }] }));
    const t = loadTaxonomyIn(otherTopic(), root);
    expect(campTaxonomies(t, otherTopic())).toEqual({
      pro: { nodes: [expect.objectContaining({ id: 'pro-beliefs-001' })] },
      con: { nodes: [expect.objectContaining({ id: 'con-beliefs-001' })] },
    });
    expect(t.situations.nodes.map(n => n.id)).toEqual(['sit-001']);
    expect([...t.allNodesById.keys()].sort()).toEqual(['con-beliefs-001', 'pro-beliefs-001', 'pro-beliefs-002', 'sit-001']);
    expect(t.syntheticStatements).toEqual({ 'pro-beliefs-001': ['p1'] });
  });

  it('the files it looks for (named in its warnings) are the context\'s, in the declared order: pro-camp, con-camp, situations-x; never accelerationist.json', () => {
    loadTaxonomyIn(otherTopic(), root);
    const names = stderr.filter(s => s.includes('File not found:')).map(s => path.basename(s.split('File not found: ')[1].split(' — ')[0]));
    expect(names.slice(0, 3)).toEqual(['pro-camp.json', 'con-camp.json', 'situations-x.json']);
    expect(names).not.toContain('accelerationist.json');
  });

  it('the three named fields are the AI camps only: a topic without them leaves them empty', () => {
    put('pro-camp.json', { nodes: [node('pro-beliefs-001')] });
    const t = loadTaxonomyIn(otherTopic(), root);
    expect([t.accelerationist.nodes, t.safetyist.nodes, t.skeptic.nodes]).toEqual([[], [], []]);
  });
});

describe('the result keeps its public shape', () => {
  it('byCamp is not enumerable: Object.keys, JSON and spread do not see it', () => {
    put('accelerationist.json', { nodes: [node('acc-beliefs-001')] }); put('safetyist.json', { nodes: [] }); put('skeptic.json', { nodes: [] });
    const t = loadTaxonomy(root);
    expect(Object.keys(t)).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations', 'edges', 'allEdges', 'embeddings', 'syntheticStatements', 'policyRegistry', 'lineageCategories', 'allNodesById', 'resolveNode']);
    expect('byCamp' in t).toBe(true);
    expect(Object.keys({ ...t })).not.toContain('byCamp');
    expect(JSON.stringify(Object.assign({}, t, { allNodesById: undefined, resolveNode: undefined }))).not.toContain('byCamp');
    expect(t.byCamp?.accelerationist).toEqual(t.accelerationist);
    expect(Object.keys(t.byCamp ?? {})).toEqual(['accelerationist', 'safetyist', 'skeptic']);
  });
  it('campTaxonomies falls back to the named fields for an object that has no byCamp', () => {
    const fake = { accelerationist: { nodes: [node('acc-beliefs-001')] }, safetyist: { nodes: [] }, skeptic: { nodes: [] } } as never;
    expect(Object.keys(campTaxonomies(fake, BUILTIN_AI_CONTEXT))).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(Object.keys(campTaxonomies(fake, otherTopic()))).toEqual([]);
  });
});

describe('the deprecated loadTaxonomy is the built-in AI topic', () => {
  it('returns what loadTaxonomyIn(BUILTIN_AI_CONTEXT) returns', () => {
    put('accelerationist.json', { nodes: [node('acc-beliefs-001'), node('acc-beliefs-002', { superseded_by: 'acc-beliefs-001' })] }); put('safetyist.json', { nodes: [node('saf-beliefs-001')] }); put('skeptic.json', { nodes: [] });
    const a = loadTaxonomy(root); const b = loadTaxonomyIn(BUILTIN_AI_CONTEXT, root);
    expect(a.accelerationist).toEqual(b.accelerationist);
    expect(a.safetyist).toEqual(b.safetyist);
    expect([...a.allNodesById.keys()]).toEqual([...b.allNodesById.keys()]);
  });
});
