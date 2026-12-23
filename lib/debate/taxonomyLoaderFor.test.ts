// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: writes its own temp .aitriad.json and data folder; the AI data is not read

// t/2203 (phase 2 B5, t/1967; for t/2202 part 2): loadTaxonomyFor takes ONLY the TopicContext and reads root and folder from it. Two invented packs with different camp keys,
// prefixes and file names sit in two temp roots; AI_TRIAD_DATA_ROOT points at a third. Each load holds only its own nodes, a folder outside the pack is refused, and the AI
// pack loads the same as loadTaxonomyIn.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { loadTaxonomyFor, loadTaxonomyIn } from './taxonomyLoader.js';

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [], ...extra });
const vec = (pov: string) => ({ pov, vector: [0.1, 0.2] });

let tmp: string;
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;

function manifestOf(camps: { key: string; prefix: string; file: string }[], taxonomyDir: string, situationsFile: string): TopicManifest {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const base = m.camps[0];
  m.camps = camps.map(c => ({ ...base, key: c.key, prefix: c.prefix, label: c.key, shortLabel: c.prefix, taxonomyFile: c.file, persona: `personas/${c.key}.soul.json`, color: `#${c.prefix.padEnd(6, '0').slice(0, 6)}` })) as unknown as TopicManifest['camps'];
  (m.situations as { file: string }).file = situationsFile;
  (m.topic as { taxonomyDir: string }).taxonomyDir = taxonomyDir;
  return m;
}

/** Write a pack: one file per camp holding nodes of that camp's prefix, a situations file, embeddings for those nodes. */
function writePack(root: string, taxonomyDir: string, camps: { key: string; prefix: string; file: string }[], situationsFile: string): void {
  const dir = path.join(root, taxonomyDir);
  fs.mkdirSync(dir, { recursive: true });
  const embeddings: Record<string, unknown> = {};
  for (const c of camps) {
    const nodes = [1, 2].map(n => node(`${c.prefix}-beliefs-00${n}`));
    fs.writeFileSync(path.join(dir, c.file), JSON.stringify({ nodes }));
    for (const n of nodes) embeddings[n.id] = vec(c.prefix);
  }
  fs.writeFileSync(path.join(dir, situationsFile), JSON.stringify({ nodes: [node('sit-001')] }));
  fs.writeFileSync(path.join(dir, 'embeddings.json'), JSON.stringify({ nodes: embeddings }));
}

const CAMPS_A = [{ key: 'builder', prefix: 'bld', file: 'builder.json' }, { key: 'steward', prefix: 'stw', file: 'steward.json' }];
const CAMPS_B = [{ key: 'grower', prefix: 'grw', file: 'grower-camp.json' }, { key: 'critic', prefix: 'crt', file: 'critic-camp.json' }, { key: 'broker', prefix: 'brk', file: 'broker-camp.json' }];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taxload-for-'));
  vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
});

describe('loadTaxonomyFor reads root and folder from the context alone', () => {
  it('two packs with different camp keys, prefixes and roots load in one process, each holding only its own nodes', () => {
    const rootA = path.join(tmp, 'pack-a'), rootB = path.join(tmp, 'pack-b'), rootEnv = path.join(tmp, 'env-root');
    writePack(rootA, 'taxonomy/data', CAMPS_A, 'situations.json');
    writePack(rootB, 'taxonomy/other', CAMPS_B, 'sits-b.json');
    // a third root the environment names: neither load may read it
    writePack(rootEnv, 'taxonomy/Origin', [{ key: 'accelerationist', prefix: 'acc', file: 'accelerationist.json' }], 'situations.json');
    process.env.AI_TRIAD_DATA_ROOT = rootEnv;
    const ctxA = createTopicContext(manifestOf(CAMPS_A, 'taxonomy/data', 'situations.json'), { packRoot: rootA });
    const ctxB = createTopicContext(manifestOf(CAMPS_B, 'taxonomy/other', 'sits-b.json'), { packRoot: rootB });

    const a = loadTaxonomyFor(ctxA);
    const b = loadTaxonomyFor(ctxB);
    const aAgain = loadTaxonomyFor(ctxA);

    expect(Object.keys(a.camps)).toEqual(['builder', 'steward']);
    expect(Object.keys(b.camps)).toEqual(['grower', 'critic', 'broker']);
    expect(a.camps.builder.nodes.map(n => n.id)).toEqual(['bld-beliefs-001', 'bld-beliefs-002']);
    expect(b.camps.broker.nodes.map(n => n.id)).toEqual(['brk-beliefs-001', 'brk-beliefs-002']);
    const idsA = [...a.allNodesById.keys?.() ?? Object.keys(a.allNodesById)];
    const idsB = [...b.allNodesById.keys?.() ?? Object.keys(b.allNodesById)];
    expect(idsA.every(id => /^(bld|stw|sit)-/.test(id)), idsA.join()).toBe(true);
    expect(idsB.every(id => /^(grw|crt|brk|sit)-/.test(id)), idsB.join()).toBe(true);
    expect(Object.keys(a.embeddings).every(id => /^(bld|stw)-/.test(id))).toBe(true);
    expect(Object.keys(b.embeddings).every(id => /^(grw|crt|brk)-/.test(id))).toBe(true);
    expect(idsA.some(id => id.startsWith('acc-'))).toBe(false);
    expect(aAgain.camps.builder.nodes).toEqual(a.camps.builder.nodes);
  });

  it('opts.taxonomyDir switches the folder inside the pack', () => {
    const root = path.join(tmp, 'pack');
    writePack(root, 'taxonomy/data', CAMPS_A, 'situations.json');
    writePack(root, 'taxonomy/next', [{ key: 'builder', prefix: 'bld', file: 'builder.json' }, { key: 'steward', prefix: 'stw', file: 'steward.json' }].map(c => c), 'situations.json');
    fs.writeFileSync(path.join(root, 'taxonomy/next', 'builder.json'), JSON.stringify({ nodes: [node('bld-beliefs-009')] }));
    const ctx = createTopicContext(manifestOf(CAMPS_A, 'taxonomy/data', 'situations.json'), { packRoot: root });
    expect(loadTaxonomyFor(ctx).camps.builder.nodes).toHaveLength(2);
    expect(loadTaxonomyFor(ctx, { taxonomyDir: 'taxonomy/next' }).camps.builder.nodes.map(n => n.id)).toEqual(['bld-beliefs-009']);
  });

  it.each(['../outside', '/abs/path', 'taxonomy/../../x', 'C:/Windows', 'taxonomy\\data', '', 'taxonomy/data.v2', 'taxonomy.json'])('refuses the folder %j', (dir) => {
    const root = path.join(tmp, 'pack');
    writePack(root, 'taxonomy/data', CAMPS_A, 'situations.json');
    const ctx = createTopicContext(manifestOf(CAMPS_A, 'taxonomy/data', 'situations.json'), { packRoot: root });
    expect(() => loadTaxonomyFor(ctx, { taxonomyDir: dir })).toThrow(/not a relative directory inside the pack/);
  });

  it('the AI pack loads the same as loadTaxonomyIn on the same data', () => {
    const repo = path.join(tmp, 'repo');
    const dataDir = path.join(repo, 'data');
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(repo, '.aitriad.json'), JSON.stringify({ data_root: dataDir, taxonomy_dir: 'taxonomy/Origin', conflicts_dir: 'conflicts', debates_dir: 'debates' }));
    const aiCamps = [{ key: 'accelerationist', prefix: 'acc', file: 'accelerationist.json' }, { key: 'safetyist', prefix: 'saf', file: 'safetyist.json' }, { key: 'skeptic', prefix: 'skp', file: 'skeptic.json' }];
    writePack(dataDir, 'taxonomy/Origin', aiCamps, 'situations.json');
    delete process.env.AI_TRIAD_DATA_ROOT;
    const ctx = createTopicContext(BUILTIN_AI_MANIFEST as unknown as TopicManifest, { packRoot: dataDir });
    const viaFor = loadTaxonomyFor(ctx);
    const viaIn = loadTaxonomyIn(ctx, repo);
    expect(viaFor.camps).toEqual(viaIn.camps);
    expect(viaFor.situations).toEqual(viaIn.situations);
    expect(viaFor.embeddings).toEqual(viaIn.embeddings);
    expect(Object.keys(viaFor.camps)).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(viaFor.camps.skeptic.nodes).toHaveLength(2);
  });
});

// t/2221 (B6): the policy registry file is the one the manifest names, and a topic without the module reads none.
describe('loadTaxonomyFor reads the policy registry named by modules.policyActions (t/2221)', () => {
  const policy = (id: string) => JSON.stringify({ policies: [{ id, action: `action ${id}`, source_povs: ['bld'] }] });
  function pack(modules: unknown) {
    const root = path.join(tmp, 'pack-pol');
    writePack(root, 'taxonomy/data', CAMPS_A, 'situations.json');
    fs.writeFileSync(path.join(root, 'taxonomy/data', 'policy_actions.json'), policy('pol-decoy'));
    fs.writeFileSync(path.join(root, 'taxonomy/data', 'policies-x.json'), policy('pol-named'));
    const m = manifestOf(CAMPS_A, 'taxonomy/data', 'situations.json');
    (m as unknown as { modules: Record<string, unknown> }).modules = { ...(m as unknown as { modules: Record<string, unknown> }).modules, policyActions: modules };
    return createTopicContext(m, { packRoot: root });
  }
  it('an enabled module reads the file the manifest names, not policy_actions.json', () => {
    const t = loadTaxonomyFor(pack({ enabled: true, prefix: 'pol', file: 'policies-x.json' }));
    expect(t.policyRegistry.map(p => p.id)).toEqual(['pol-named']);
  });
  it('the default name still reads policy_actions.json (the AI pack)', () => {
    const t = loadTaxonomyFor(pack({ enabled: true, prefix: 'pol', file: 'policy_actions.json' }));
    expect(t.policyRegistry.map(p => p.id)).toEqual(['pol-decoy']);
  });
  it('a disabled module has an empty registry and the file is not read', () => {
    const t = loadTaxonomyFor(pack({ enabled: false }));
    expect(t.policyRegistry).toEqual([]);
  });
});
