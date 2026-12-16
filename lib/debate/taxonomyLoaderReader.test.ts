// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2224 (B7, t/2204 criterion 2): loadTaxonomyForReader opens EVERY file of the taxonomy through a TopicByteReader (text and the binary synthetic embeddings) and
// returns the same taxonomy as the fs loader loadTaxonomyFor. The hosted server reads packs through the GitHub API, so these tests also run it over a backend reader.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { createBackendTopicReader, createFsTopicReader, type TopicByteReader } from '../topic/reader.js';
import { clearGlobalRecorder, setGlobalRecorder } from '../flight-recorder/index.js';
import { loadTaxonomyFor, loadTaxonomyForReader, type TopicTaxonomy } from './taxonomyLoader.js';

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [], ...extra });

function npy(rows: number[][]): Buffer {
  const cols = rows[0].length;
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${rows.length}, ${cols}), }`;
  const pad = 64 - ((10 + header.length + 1) % 64);
  header = header + ' '.repeat(pad === 64 ? 0 : pad) + '\n';
  const head = Buffer.alloc(10);
  head[0] = 0x93; head.write('NUMPY', 1, 'ascii'); head[6] = 1; head[7] = 0; head.writeUInt16LE(header.length, 8);
  const data = Buffer.alloc(rows.length * cols * 4);
  rows.forEach((r, i) => r.forEach((v, j) => data.writeFloatLE(v, (i * cols + j) * 4)));
  return Buffer.concat([head, Buffer.from(header, 'ascii'), data]);
}

interface Camp { key: string; prefix: string; file: string }
const CAMPS_A: Camp[] = [{ key: 'builder', prefix: 'bld', file: 'builder-camp.json' }, { key: 'steward', prefix: 'stw', file: 'steward.json' }];
const CAMPS_B: Camp[] = [{ key: 'grower', prefix: 'grw', file: 'grower.json' }, { key: 'critic', prefix: 'crt', file: 'critic.json' }];

function manifestOf(camps: Camp[], dir: string, situationsFile: string, policy: { enabled: true; file: string } | { enabled: false }): TopicManifest {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const base = m.camps[0];
  m.camps = camps.map(c => ({ ...base, key: c.key, prefix: c.prefix, label: c.key, shortLabel: c.prefix, taxonomyFile: c.file, persona: `personas/${c.key}.soul.json`, color: `#${c.prefix.padEnd(6, '0').slice(0, 6)}` })) as unknown as TopicManifest['camps'];
  (m.situations as { file: string }).file = situationsFile;
  (m.topic as { taxonomyDir: string }).taxonomyDir = dir;
  const mods = (m as unknown as { modules: Record<string, unknown> }).modules;
  mods.policyActions = policy.enabled ? { enabled: true, prefix: 'pol', file: policy.file } : { enabled: false };
  return m;
}

/** A pack with EVERY file kind the loader reads. */
function writeFullPack(root: string, dir: string, camps: Camp[], situationsFile: string, policyFile: string): void {
  const d = path.join(root, dir);
  fs.mkdirSync(path.join(d, 'synthetic'), { recursive: true });
  const emb: Record<string, unknown> = {};
  for (const c of camps) {
    const nodes = [1, 2].map(n => node(`${c.prefix}-beliefs-00${n}`, n === 2 ? { superseded_by: `${c.prefix}-beliefs-001` } : {}));
    fs.writeFileSync(path.join(d, c.file), JSON.stringify({ nodes }));
    emb[`${c.prefix}-beliefs-001`] = { pov: c.prefix, vector: [9, 9] };
    fs.writeFileSync(path.join(d, 'synthetic', `embeddings_${c.prefix}.npy`), npy([[1, 2], [3, 4]]));
    fs.writeFileSync(path.join(d, 'synthetic', `index_${c.prefix}.json`), JSON.stringify({ [`${c.prefix}-beliefs-001`]: { start: 0, count: 2 } }));
    fs.writeFileSync(path.join(d, 'synthetic', `corpus_${c.prefix}.json`), JSON.stringify({ entries: [{ node_id: `${c.prefix}-beliefs-001`, statement: `s-${c.prefix}` }, { node_id: `${c.prefix}-beliefs-001`, statement: 'gone', pruned: true }] }));
  }
  fs.writeFileSync(path.join(d, situationsFile), JSON.stringify({ nodes: [node('sit-001')] }));
  fs.writeFileSync(path.join(d, 'embeddings.json'), JSON.stringify({ nodes: emb }));
  fs.writeFileSync(path.join(d, 'edges.json'), JSON.stringify({ _schema_version: '1', _doc: '', last_modified: '', edge_types: [], edges: [{ source: `${camps[0].prefix}-beliefs-001`, target: 'sit-001', type: 'x' }] }));
  fs.writeFileSync(path.join(d, policyFile), JSON.stringify({ policies: [{ id: 'pol-001', action: 'a', source_povs: [camps[0].prefix] }] }));
  fs.writeFileSync(path.join(d, 'lineage_categories.json'), JSON.stringify({ mapping: { x: 'y' }, level2_categories: [{ id: 'l2', label: 'L2', l1_parent: 'y', member_count: 1 }] }));
}

/** Everything of a taxonomy that is data (the lookup functions are compared by what they answer). */
function dataOf(t: TopicTaxonomy): unknown {
  const { allNodesById, resolveNode, ...rest } = t;
  return { ...rest, ids: [...(allNodesById instanceof Map ? allNodesById.keys() : Object.keys(allNodesById))].sort(), resolved: resolveNode('bld-beliefs-002')?.id ?? null };
}

let tmp: string;
let stderr: string[];
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taxload-reader-'));
  delete process.env.AI_TRIAD_DATA_ROOT;
  stderr = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(((x: string | Uint8Array) => { stderr.push(String(x)); return true; }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
});

function packA() {
  const root = path.join(tmp, 'pack-a');
  writeFullPack(root, 'taxonomy/data', CAMPS_A, 'contested.json', 'policies-x.json');
  return { root, ctx: createTopicContext(manifestOf(CAMPS_A, 'taxonomy/data', 'contested.json', { enabled: true, file: 'policies-x.json' }), { packRoot: root }) };
}

describe('loadTaxonomyForReader returns what the fs loader returns', () => {
  it('through the fs reader, for a pack with every file kind (camps, situations, edges, embeddings, synthetic npy/index/corpus, policy file, lineage)', async () => {
    const { root, ctx } = packA();
    const viaFs = loadTaxonomyFor(ctx);
    const viaReader = await loadTaxonomyForReader(ctx, createFsTopicReader(root));
    expect(dataOf(viaReader)).toEqual(dataOf(viaFs));
    // the binary file really went through the reader: the synthetic vectors are in the result
    expect(viaReader.embeddings['bld-beliefs-001']).toEqual({ pov: 'bld', vector: [9, 9], vectors: [[1, 2], [3, 4]] });
    expect(viaReader.syntheticStatements).toEqual({ 'bld-beliefs-001': ['s-bld'], 'stw-beliefs-001': ['s-stw'] });
    expect(viaReader.policyRegistry.map(p => p.id)).toEqual(['pol-001']);
    expect(viaReader.lineageCategories?.mapping).toEqual({ x: { l1: 'y', l2: 'uncategorized' } });
    expect(viaReader.edges?.edges).toHaveLength(1);
    expect(viaReader.camps.builder.nodes.map(n => n.id)).toEqual(['bld-beliefs-001']); // the superseded node is filtered, as on disk
  });

  it('through a backend reader (the hosted shape: virtual base, a ref, a bytes read), and every request carries the ref and the base', async () => {
    const { root, ctx } = packA();
    const calls: string[] = [];
    const read = vi.fn(async (full: string, o: { ref?: string }) => { calls.push(`t:${full}@${o.ref}`); const f = path.join(root, full.replace(/^repo\/pack\//, '')); return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : null; });
    const readBytes = vi.fn(async (full: string, o: { ref?: string }) => { calls.push(`b:${full}@${o.ref}`); const f = path.join(root, full.replace(/^repo\/pack\//, '')); return fs.existsSync(f) ? new Uint8Array(fs.readFileSync(f)) : null; });
    const reader = createBackendTopicReader(read, { base: 'repo/pack', readBytes });
    const viaReader = await loadTaxonomyForReader(ctx, reader, { ref: 'abc123' });
    expect(dataOf(viaReader)).toEqual(dataOf(loadTaxonomyFor(ctx)));
    expect(calls.length).toBeGreaterThan(8);
    for (const c of calls) { expect(c.startsWith('t:repo/pack/taxonomy/data/') || c.startsWith('b:repo/pack/taxonomy/data/'), c).toBe(true); expect(c.endsWith('@abc123'), c).toBe(true); }
    expect(calls.filter(c => c.startsWith('b:')).map(c => c.replace(/^b:.*\//, '').replace(/@.*/, '')).sort()).toEqual(['embeddings_bld.npy', 'embeddings_stw.npy']);
    expect(calls.some(c => c.includes('contested.json'))).toBe(true);   // the manifest's situations file name
    expect(calls.some(c => c.includes('policies-x.json'))).toBe(true);  // the manifest's policy file name
    expect(calls.some(c => c.includes('policy_actions.json'))).toBe(false);
  });

  it('a file the reader says is absent is absent exactly as on disk: the empty default and the same WARN, naming the folder and file', async () => {
    const { root, ctx } = packA();
    fs.rmSync(path.join(root, 'taxonomy/data/edges.json'));
    fs.rmSync(path.join(root, 'taxonomy/data/lineage_categories.json'));
    const viaReader = await loadTaxonomyForReader(ctx, createFsTopicReader(root));
    expect(viaReader.edges).toBeNull();
    expect(viaReader.lineageCategories).toBeUndefined();
    expect(stderr.filter(l => /File not found: taxonomy\/data\/edges\.json/.test(l))).toHaveLength(1);
    const viaFs = loadTaxonomyFor(ctx);
    expect(dataOf(viaReader)).toEqual(dataOf(viaFs));
  });

  it('a file that does not parse is an empty default with a WARN, not a throw', async () => {
    const { root, ctx } = packA();
    fs.writeFileSync(path.join(root, 'taxonomy/data/embeddings.json'), '{not json');
    const t = await loadTaxonomyForReader(ctx, createFsTopicReader(root));
    expect(Object.keys(t.embeddings).every(k => t.embeddings[k].vectors)).toBe(true); // only the synthetic rows remain
    expect(stderr.some(l => /Failed to parse taxonomy\/data\/embeddings\.json/.test(l))).toBe(true);
  });

  it('an unparsable file through the reader records one system.error WARN naming the folder and file, and loads the empty default', async () => {
    const { root, ctx } = packA();
    fs.writeFileSync(path.join(root, 'taxonomy/data/edges.json'), '{"edges": [');
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      const t = await loadTaxonomyForReader(ctx, createFsTopicReader(root));
      expect(t.edges).toBeNull();
      expect(t.allEdges).toBeNull();
      const warns = record.mock.calls.map(c => c[0]).filter(e => e.component === 'taxonomy-loader' && e.level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0]).toMatchObject({ type: 'system.error', message: 'Failed to parse taxonomy/data/edges.json — using empty default' });
      expect(warns[0].error.name).toBe('SyntaxError');
      expect(stderr.filter(l => /Failed to parse taxonomy\/data\/edges\.json: .* — using empty default/.test(l))).toHaveLength(1);
    } finally { clearGlobalRecorder(); }
  });

  it('a disabled policy module reads no policy file', async () => {
    const root = path.join(tmp, 'pack-nopol');
    writeFullPack(root, 'taxonomy/data', CAMPS_A, 'contested.json', 'policy_actions.json');
    const ctx = createTopicContext(manifestOf(CAMPS_A, 'taxonomy/data', 'contested.json', { enabled: false }), { packRoot: root });
    const asked: string[] = [];
    const reader: TopicByteReader = { readText: async (p) => { asked.push(p); return createFsTopicReader(root).readText(p); }, readBytes: (p) => createFsTopicReader(root).readBytes(p) };
    const t = await loadTaxonomyForReader(ctx, reader);
    expect(t.policyRegistry).toEqual([]);
    expect(asked.some(p => p.includes('policy'))).toBe(false);
  });
});

describe('two packs through readers in one process', () => {
  it('each holds only its own nodes, with AI_TRIAD_DATA_ROOT pointing at the other pack, in both orders', async () => {
    const a = packA();
    const rootB = path.join(tmp, 'pack-b');
    writeFullPack(rootB, 'taxonomy/other', CAMPS_B, 'situations.json', 'policy_actions.json');
    const ctxB = createTopicContext(manifestOf(CAMPS_B, 'taxonomy/other', 'situations.json', { enabled: true, file: 'policy_actions.json' }), { packRoot: rootB });
    process.env.AI_TRIAD_DATA_ROOT = rootB;
    for (const order of [['a', 'b'], ['b', 'a'], ['a', 'b']] as const) {
      for (const which of order) {
        const t = which === 'a' ? await loadTaxonomyForReader(a.ctx, createFsTopicReader(a.root)) : await loadTaxonomyForReader(ctxB, createFsTopicReader(rootB));
        const own = which === 'a' ? ['builder', 'steward'] : ['grower', 'critic'];
        const ownPrefixes = which === 'a' ? /^(bld|stw)-|^sit-/ : /^(grw|crt)-|^sit-/;
        expect(Object.keys(t.camps)).toEqual(own);
        for (const c of Object.values(t.camps)) for (const n of c.nodes) expect(n.id).toMatch(ownPrefixes);
        for (const id of Object.keys(t.embeddings)) expect(id).toMatch(ownPrefixes);
      }
    }
  });
});

describe('refusals', () => {
  it.each(['../outside', '/abs', 'taxonomy/data.v2', 'taxonomy.json', ''])('refuses the folder %j before any read', async (dir) => {
    const { root, ctx } = packA();
    const readText = vi.fn(async () => null);
    const reader: TopicByteReader = { readText, readBytes: async () => null };
    await expect(loadTaxonomyForReader(ctx, reader, { taxonomyDir: dir })).rejects.toThrow(/not a relative directory inside the pack/);
    expect(readText).not.toHaveBeenCalled();
    void root;
  });

  it('a reader that throws (containment, an unreachable store) makes the load throw: nothing is swallowed', async () => {
    const { ctx } = packA();
    const boom: TopicByteReader = { readText: async () => { throw new Error('store unreachable'); }, readBytes: async () => null };
    await expect(loadTaxonomyForReader(ctx, boom)).rejects.toThrow('store unreachable');
  });

  it('a reader WITHOUT a bytes read serves a pack that has no synthetic files, and refuses (not swallows) one that has them', async () => {
    const { root, ctx } = packA();
    const textOnly = (r: string) => createBackendTopicReader(async (full) => { const f = path.join(r, full); return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : null; });
    await expect(loadTaxonomyForReader(ctx, textOnly(root))).rejects.toThrow(/without a bytes read/);
    fs.rmSync(path.join(root, 'taxonomy/data/synthetic'), { recursive: true });
    const t = await loadTaxonomyForReader(ctx, textOnly(root));
    expect(Object.keys(t.camps)).toEqual(['builder', 'steward']);
    // a lone .npy with no index is not read either (the core skips a half-present pair)
    fs.mkdirSync(path.join(root, 'taxonomy/data/synthetic'));
    fs.writeFileSync(path.join(root, 'taxonomy/data/synthetic/embeddings_bld.npy'), npy([[1, 2]]));
    await expect(loadTaxonomyForReader(ctx, textOnly(root))).resolves.toBeDefined();
  });

  it('a path of the reader that escapes the pack (the fs reader refuses a link) is not caught and turned into an empty taxonomy', async () => {
    const { root, ctx } = packA();
    const outside = path.join(tmp, 'outside.json');
    fs.writeFileSync(outside, JSON.stringify({ nodes: [node('bld-beliefs-777')] }));
    const link = path.join(root, 'taxonomy/data/steward.json');
    fs.rmSync(link);
    try { fs.symlinkSync(outside, link, 'file'); } catch { return; } // no symlink right on this machine: nothing to prove here
    await expect(loadTaxonomyForReader(ctx, createFsTopicReader(root))).rejects.toThrow(/outside the pack/);
  });
});

describe('bytes from a pooled buffer', () => {
  it('a reader that returns a VIEW into a larger buffer (non-zero offset, as a pooled Node Buffer does) still gives the right vectors', async () => {
    const { root, ctx } = packA();
    const fsReader = createFsTopicReader(root);
    const reader: TopicByteReader = {
      readText: (p, o) => fsReader.readText(p, o),
      async readBytes(p, o) {
        const b = await fsReader.readBytes(p, o);
        if (!b) return null;
        const big = new Uint8Array(b.length + 37).fill(0xAB);
        big.set(b, 17);
        return big.subarray(17, 17 + b.length);
      },
    };
    const t = await loadTaxonomyForReader(ctx, reader);
    expect(t.embeddings['bld-beliefs-001'].vectors).toEqual([[1, 2], [3, 4]]);
  });
});
