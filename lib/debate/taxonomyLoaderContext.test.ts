// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: writes its own temp .aitriad.json and data folder; the AI data is not read

// t/2063 (phase 2 slice B3, t/1967; gate t/1944#7): the CONTEXT-SWAP test for the taxonomy loader. loadTaxonomyIn must read the camp files, the situations
// file and the synthetic corpus prefixes from the context it is given, not the built-in AI names. taxonomyLoaderCharacterisation.test.ts pins that the
// built-in AI topic loads as before; this file proves the read is real, and pins the shape of the result (the new per-camp view is NOT enumerable).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { ActionableError } from './errors.js';
import { loadTaxonomy, loadTaxonomyIn, legacyTaxonomy } from './taxonomyLoader.js';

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
    expect(t.camps).toEqual({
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

  it('the result has the camps as one plain map in the topic declared order and NO named camp fields', () => {
    put('pro-camp.json', { nodes: [node('pro-beliefs-001')] });
    const t = loadTaxonomyIn(otherTopic(), root);
    expect(Object.keys(t.camps)).toEqual(['pro', 'con']);
    for (const k of ['accelerationist', 'safetyist', 'skeptic']) expect(k in t).toBe(false);
  });
});

describe('the two shapes (PA ruling t/2063#5: no hidden property, no fallback)', () => {
  it('the TopicTaxonomy camps map is an ordinary enumerable field: Object.keys, spread and JSON see it', () => {
    put('pro-camp.json', { nodes: [node('pro-beliefs-001')] }); put('con-camp.json', { nodes: [] });
    const t = loadTaxonomyIn(otherTopic(), root);
    expect(Object.keys(t)[0]).toBe('camps');
    expect(Object.keys({ ...t })).toContain('camps');
    expect(JSON.parse(JSON.stringify({ camps: t.camps })).camps.pro.nodes).toHaveLength(1);
  });
  it('a TopicTaxonomy carries the id of the topic it was loaded for (t/1967), after camps', () => {
    put('pro-camp.json', { nodes: [] }); put('con-camp.json', { nodes: [] });
    const ctx = otherTopic();
    expect(loadTaxonomyIn(ctx, root).topicId).toBe(ctx.id);
  });
  it('the legacy loadTaxonomy result has EXACTLY the keys it has today and no camps map or extra property', () => {
    put('accelerationist.json', { nodes: [node('acc-beliefs-001')] }); put('safetyist.json', { nodes: [] }); put('skeptic.json', { nodes: [] });
    const t = loadTaxonomy(root);
    expect(Object.keys(t)).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations', 'edges', 'allEdges', 'embeddings', 'syntheticStatements', 'policyRegistry', 'lineageCategories', 'allNodesById', 'resolveNode']);
    expect(Object.getOwnPropertyNames(t)).toEqual(Object.keys(t));
    expect('camps' in t).toBe(false);
    expect('byCamp' in t).toBe(false);
  });
  it('legacyTaxonomy fills the three fields from the camps map and reuses everything else', () => {
    put('accelerationist.json', { nodes: [node('acc-beliefs-001')] }); put('safetyist.json', { nodes: [node('saf-beliefs-001')] }); put('skeptic.json', { nodes: [] });
    const t = loadTaxonomyIn(BUILTIN_AI_CONTEXT, root);
    const l = legacyTaxonomy(t, BUILTIN_AI_CONTEXT);
    expect(l.accelerationist).toBe(t.camps.accelerationist);
    expect(l.safetyist).toBe(t.camps.safetyist);
    expect(l.skeptic).toBe(t.camps.skeptic);
    expect(l.allNodesById).toBe(t.allNodesById);
    expect(l.resolveNode).toBe(t.resolveNode);
  });
  it('legacyTaxonomy THROWS for a topic whose camps are not exactly the three, with the camps named', () => {
    const t = loadTaxonomyIn(otherTopic(), root);
    let err: unknown;
    try { legacyTaxonomy(t, otherTopic()); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ActionableError);
    expect((err as ActionableError).message).toContain('topic ' + otherTopic().id + ' has the camps [pro, con], but the legacy shape holds exactly [accelerationist, safetyist, skeptic]');
  });
  it('legacyTaxonomy throws for THREE camps whose keys are not the legacy three (the count alone is not enough)', () => {
    const base = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
    const camps = base.camps.map((c, i) => ({ ...c, key: 'k' + i, prefix: 'k' + 'abc'[i], label: 'K' + i, taxonomyFile: 'k' + i + '.json', persona: 'personas/k' + i + '.soul.json' }));
    const three = createTopicContext({ ...base, camps } as unknown as TopicManifest, { packRoot: '<t>' });
    expect(() => legacyTaxonomy(loadTaxonomyIn(three, root), three)).toThrow(ActionableError);
  });
  it('legacyTaxonomy throws for two of the three camps and for the three plus another', () => {
    const base = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
    const two = createTopicContext({ ...base, camps: base.camps.slice(0, 2) } as TopicManifest, { packRoot: '<t>' });
    const four = createTopicContext({ ...base, camps: [...base.camps, { ...base.camps[0], key: 'extra', prefix: 'ex', label: 'Extra', taxonomyFile: 'extra.json', persona: 'personas/extra.soul.json' }] } as unknown as TopicManifest, { packRoot: '<t>' });
    expect(() => legacyTaxonomy(loadTaxonomyIn(two, root), two)).toThrow(ActionableError);
    expect(() => legacyTaxonomy(loadTaxonomyIn(four, root), four)).toThrow(ActionableError);
  });
});

describe('the deprecated loadTaxonomy is the built-in AI topic', () => {
  it('returns what loadTaxonomyIn(BUILTIN_AI_CONTEXT) returns', () => {
    put('accelerationist.json', { nodes: [node('acc-beliefs-001'), node('acc-beliefs-002', { superseded_by: 'acc-beliefs-001' })] }); put('safetyist.json', { nodes: [node('saf-beliefs-001')] }); put('skeptic.json', { nodes: [] });
    const a = loadTaxonomy(root); const b = loadTaxonomyIn(BUILTIN_AI_CONTEXT, root);
    expect(a.accelerationist).toEqual(b.camps.accelerationist);
    expect(a.safetyist).toEqual(b.camps.safetyist);
    expect([...a.allNodesById.keys()]).toEqual([...b.allNodesById.keys()]);
  });
});

// Quality #6894 (p/132#342): a topic with FOUR camps loads all four (the loader does not cap the camp list at the built-in three).
describe('loadTaxonomyIn with four camps', () => {
  function fourCampTopic() {
    const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
    const camp = m.camps[0];
    m.camps = ['aa', 'bb', 'cc4', 'dd'].map((k, i) => ({ ...camp, key: `camp-${k}`, prefix: k, label: k, shortLabel: k, taxonomyFile: `${k}-camp.json`, persona: `personas/${k}.soul.json`, color: `#11223${i}` })) as unknown as TopicManifest['camps'];
    return createTopicContext(m, { packRoot: '<four-test>' });
  }
  it('every camp of the topic is read: four camp lists, four camps in allNodesById, in the declared order', () => {
    const ctx = fourCampTopic();
    for (const k of ['aa', 'bb', 'cc4', 'dd']) put(`${k}-camp.json`, { nodes: [node(`${k}-beliefs-001`), node(`${k}-beliefs-002`, { superseded_by: `${k}-beliefs-001` })] });
    const t = loadTaxonomyIn(ctx, root);
    expect(Object.keys(t.camps)).toEqual(['camp-aa', 'camp-bb', 'camp-cc4', 'camp-dd']);
    for (const k of ['aa', 'bb', 'cc4', 'dd']) expect(t.camps[`camp-${k}`].nodes.map(n => n.id)).toEqual([`${k}-beliefs-001`]);
    expect([...t.allNodesById.keys()].sort()).toEqual(['aa-beliefs-001', 'aa-beliefs-002', 'bb-beliefs-001', 'bb-beliefs-002', 'cc4-beliefs-001', 'cc4-beliefs-002', 'dd-beliefs-001', 'dd-beliefs-002']);
  });
});
