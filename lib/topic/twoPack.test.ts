// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: asserts the two fixture packs never touch the AI data root or .aitriad.json; it reads no real AI data (t/2803)

// @vitest-environment node
// t/2202 (phase 4 A, part 1): the two-pack test at library level, the gate for phase 6's server work (t/2155#3).
//
// Two invented packs (lib/topic/__fixtures__/two-pack/pack-a, pack-b: no AI content; camp keys, prefixes, colours and topic ids all differ
// from each other and from the AI pack's) are loaded through lib/topic in ONE process, in both orders and interleaved. Neither may see the
// other's camps, id prefixes, file map or documents, and the AI pack is not involved: AI_TRIAD_DATA_ROOT is unset and `.aitriad.json` is not read.
//
// The taxonomy half (part 2, t/2202) is in the last describe: each pack's taxonomy is loaded through `loadTaxonomyFor(ctx)` of lib/debate (t/2203, B5), which
// takes the TopicContext alone.
//
// NOT COVERED YET (stated here so the gap is a decision, not a surprise):
//   - personas: lib/debate/twoPackPersonas.test.ts covers them (t/2810); this file covers the wording and intro files (t/2809, below).
//   - the server: phase 6's two-topic server test (t/2161).
//
// The mutant that must turn it red: a loader whose state is shared between instances (loader.ts `const states = new Map()` moved to module
// scope, so the second pack is served the first pack's context). Run it by hand and read the failure; see the PR body.
// The wording half's mutant (t/2809): `readWording`'s result cached in one module-level map keyed by file alone (packContent.ts) turns its cases red.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebateSessionSchema } from '../debate/schemas.js';
import { loadTaxonomyFor, type TopicTaxonomy } from '../debate/taxonomyLoader.js';
import { extractSummaryEvidenceLinks } from '../sourceIndex/evidenceUnion.js';
import {
  BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest, checkConflictDocument, checkIntro, readCampRecord, checkWording, neutralCopy, checkPovTaxonomyDocument, checkSituationsDocument, createFsTopicReader, createTopicLoader,
  type TopicContext,
} from './index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '__fixtures__', 'two-pack');
const SCHEMAS = path.join(HERE, '..', '..', 'taxonomy', 'schemas');

interface PackSpec { dir: string; root: string; id: string; camps: Record<string, string>; situationsFile: string }
const A: PackSpec = { dir: 'pack-a', root: path.join(FIXTURES, 'pack-a'), id: 'tidal-power', camps: { builder: 'bld', steward: 'stw', witness: 'wit' }, situationsFile: 'situations.json' };
const B: PackSpec = { dir: 'pack-b', root: path.join(FIXTURES, 'pack-b'), id: 'orchard-trade', camps: { grower: 'grw', broker: 'brk', critic: 'crt' }, situationsFile: 'contested.json' };
const warnings: string[] = [];

/** A fresh loader per call: the point of the test is that two independent loaders in one process share nothing. */
function loaderFor(pack: PackSpec) {
  return createTopicLoader(createFsTopicReader(pack.root), { packRoot: pack.root, warn: (_level, message) => { warnings.push(message); } });
}
const load = (pack: PackSpec): Promise<TopicContext> => loaderFor(pack).load();
/** A context built straight from the pack's manifest on disk (the loader of lib/debate is synchronous, so the async TopicLoader is not used here). */
const contextOf = (pack: PackSpec): TopicContext => createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(pack.root, 'topic.json'), 'utf8')), pack.dir), { packRoot: pack.root });
const readJson = async (pack: PackSpec, packPath: string): Promise<unknown> => JSON.parse(await createFsTopicReader(pack.root).readText(packPath) as string);

const aiKeys = BUILTIN_AI_CONTEXT.campKeys;
const aiPrefixes = BUILTIN_AI_CONTEXT.camps.map((c) => c.prefix);

/** Everything a context says about its pack, as plain data. */
function snapshot(ctx: TopicContext) {
  return {
    id: ctx.id,
    packRoot: ctx.packRoot,
    campKeys: [...ctx.campKeys],
    prefixes: ctx.camps.map((c) => c.prefix),
    nodePrefixes: ctx.camps.map((c) => c.nodePrefix),
    files: Object.fromEntries(ctx.camps.map((c) => [c.key, ctx.taxonomyFile(c.key)])),
    situations: ctx.situationsFile(),
    pattern: ctx.nodeIdPattern.source,
    personas: ctx.personaFiles().map((p) => p.path),
  };
}

function expectOwnContext(ctx: TopicContext, own: PackSpec, other: PackSpec): void {
  expect(ctx.id).toBe(own.id);
  expect(ctx.packRoot).toBe(own.root);
  expect([...ctx.campKeys]).toEqual(Object.keys(own.camps));
  expect(ctx.camps.map((c) => c.prefix)).toEqual(Object.values(own.camps));
  // nothing of the other pack, and nothing of the AI pack
  for (const key of Object.keys(other.camps)) { expect(ctx.campByKey(key), key).toBeUndefined(); expect(ctx.campKeys).not.toContain(key); }
  for (const prefix of Object.values(other.camps)) { expect(ctx.campByPrefix(prefix), prefix).toBeUndefined(); expect(ctx.nodeIdPattern.source).not.toContain(prefix); }
  for (const key of aiKeys) expect(ctx.campByKey(key), key).toBeUndefined();
  for (const prefix of aiPrefixes) expect(ctx.campByPrefix(prefix), prefix).toBeUndefined();
  // the file map is the pack's own: every path is under its root and names its own camp files
  const snap = snapshot(ctx);
  for (const [key, file] of Object.entries(snap.files)) {
    expect(file.startsWith(`${own.root.replace(/\\/g, '/')}/`) || file.startsWith(`${own.root}/`), file).toBe(true);
    expect(file.endsWith(`/${ctx.campByKey(key)?.taxonomyFile}`), file).toBe(true);
    expect(file).not.toContain(other.dir);
  }
  expect(snap.situations).not.toContain(other.dir);
  expect(snap.situations.endsWith(`/${own.situationsFile}`), snap.situations).toBe(true);
  for (const p of snap.personas) expect(p.replace(/\\/g, '/').startsWith(`${own.root.replace(/\\/g, '/')}/`), p).toBe(true);
  for (const p of snap.personas) expect(p).not.toContain(other.dir);
  // a node id of the other pack is not a node id here, and the reverse
  for (const prefix of Object.values(other.camps)) {
    expect(ctx.isNodeId(`${prefix}-desires-001`), prefix).toBe(false);
    expect(ctx.campOfNodeId(`${prefix}-beliefs-001`)).toBeUndefined();
  }
  for (const [key, prefix] of Object.entries(own.camps)) {
    expect(ctx.isNodeId(`${prefix}-desires-001`)).toBe(true);
    expect(ctx.campOfNodeId(`${prefix}-intentions-003`)?.valueOf()).toMatchObject({ key });
  }
  expect(ctx.campOfNodeId('sit-001')).toBe('situations');
}

const validator = (name: string) => new Ajv2020({ allErrors: true, strict: false, validateFormats: false }).compile(JSON.parse(fs.readFileSync(path.join(SCHEMAS, name), 'utf8')) as object);

describe('the two fixture packs are valid packs of their own', () => {
  it('their ids, camp keys, prefixes and colours differ from each other and from the AI pack', () => {
    const manifests = [A, B].map((p) => JSON.parse(fs.readFileSync(path.join(p.root, 'topic.json'), 'utf8')) as { topic: { id: string }; camps: { key: string; prefix: string; color: string }[] });
    const [ma, mb] = manifests;
    expect(ma.topic.id).not.toBe(mb.topic.id);
    const keys = [...ma.camps, ...mb.camps, ...BUILTIN_AI_CONTEXT.camps];
    for (const field of ['key', 'prefix', 'color'] as const) {
      const values = keys.map((c) => c[field].toLowerCase());
      expect(new Set(values).size, field).toBe(values.length);
    }
    expect([ma.topic.id, mb.topic.id]).not.toContain(BUILTIN_AI_CONTEXT.id);
  });

  it.each([A, B])('the taxonomy, situations and conflict files of $dir pass the repository schemas and the topic checks of their own pack', async (pack) => {
    const ctx = await load(pack);
    const pov = validator('pov-taxonomy.schema.json');
    for (const camp of ctx.camps) {
      const doc = await readJson(pack, `${ctx.taxonomyDir}/${camp.taxonomyFile}`);
      expect(pov(doc), `${camp.key}: ${JSON.stringify(pov.errors)}`).toBe(true);
      expect(checkPovTaxonomyDocument(ctx, doc), camp.key).toEqual([]);
    }
    const situations = validator('situations-taxonomy.schema.json');
    const sit = await readJson(pack, `${ctx.taxonomyDir}/${pack.situationsFile}`);
    expect(situations(sit), JSON.stringify(situations.errors)).toBe(true);
    expect(checkSituationsDocument(ctx, sit)).toEqual([]);
    const conflict = validator('conflict.schema.json');
    const doc = (await readJson(pack, 'conflicts/conflicts.json')).conflicts[0];
    expect(conflict(doc), JSON.stringify(conflict.errors)).toBe(true);
    expect(checkConflictDocument(ctx, doc)).toEqual([]);
  });

  it('each pack\'s documents FAIL the other pack\'s checks: the checks can see a leak', async () => {
    const [ca, cb] = [await load(A), await load(B)];
    for (const [ctx, doc] of [[cb, await readJson(A, 'taxonomy/data/builder.json')], [ca, await readJson(B, 'taxonomy/data/grower.json')]] as const) {
      expect(checkPovTaxonomyDocument(ctx, doc).length).toBeGreaterThan(0);
    }
    expect(checkSituationsDocument(cb, await readJson(A, `taxonomy/data/${A.situationsFile}`)).length).toBeGreaterThan(0);
    expect(checkSituationsDocument(ca, await readJson(B, `taxonomy/data/${B.situationsFile}`)).length).toBeGreaterThan(0);
    expect(checkConflictDocument(cb, (await readJson(A, 'conflicts/conflicts.json')).conflicts[0]).length).toBeGreaterThan(0);
    expect(checkConflictDocument(ca, (await readJson(B, 'conflicts/conflicts.json')).conflicts[0]).length).toBeGreaterThan(0);
  });
});

describe('two packs in one process (t/2202)', () => {
  let savedRoot: string | undefined;
  beforeEach(() => { savedRoot = process.env.AI_TRIAD_DATA_ROOT; delete process.env.AI_TRIAD_DATA_ROOT; warnings.length = 0; });
  afterEach(() => { if (savedRoot !== undefined) process.env.AI_TRIAD_DATA_ROOT = savedRoot; vi.restoreAllMocks(); });

  it('A then B: each context holds only its own camps, prefixes, file map and node ids', async () => {
    expectOwnContext(await load(A), A, B);
    expectOwnContext(await load(B), B, A);
  });

  it('B then A gives the same contexts', async () => {
    const b = await load(B); const a = await load(A);
    expectOwnContext(b, B, A);
    expectOwnContext(a, A, B);
  });

  it('interleaved A, B, A, B, A, B on SEPARATE loaders: every load returns its own pack and equals its first snapshot', async () => {
    const la = loaderFor(A); const lb = loaderFor(B);
    const first = { a: snapshot(await la.load()), b: snapshot(await lb.load()) };
    expect(first.a).not.toEqual(first.b);
    for (let i = 0; i < 3; i++) {
      const a = await la.load(); const b = await lb.load();
      expectOwnContext(a, A, B); expectOwnContext(b, B, A);
      expect(snapshot(a)).toEqual(first.a);
      expect(snapshot(b)).toEqual(first.b);
    }
  });

  it('two loaders created BEFORE either loads, loaded in the opposite order, and concurrently', async () => {
    const la = loaderFor(A); const lb = loaderFor(B);
    const [b, a] = [await lb.load(), await la.load()];
    expectOwnContext(a, A, B); expectOwnContext(b, B, A);
    const [a2, b2] = await Promise.all([loaderFor(A).load(), loaderFor(B).load()]);
    expectOwnContext(a2, A, B); expectOwnContext(b2, B, A);
  });

  it('the loaders keep separate state: statistics of one are not the other\'s, and a reset of one does not clear the other', async () => {
    const la = loaderFor(A); const lb = loaderFor(B);
    await la.load(); await la.load();
    expect(Object.values(lb.stats())).toEqual([]);
    await lb.load();
    const ra = Object.values(la.stats())[0].reads; const rb = Object.values(lb.stats())[0].reads;
    expect(ra).toBe(1); expect(rb).toBe(1);
    lb.resetForTest();
    expect(Object.values(lb.stats())).toEqual([]);
    expect(Object.values(la.stats())[0].reads).toBe(1);
    expectOwnContext(await la.load(), A, B);
  });

  it('a reader of one pack cannot read the other pack\'s files, and a path with .. is refused', async () => {
    const ra = createFsTopicReader(A.root); const rb = createFsTopicReader(B.root);
    expect(await ra.readText('taxonomy/data/builder.json')).not.toBeNull();
    expect(await rb.readText('taxonomy/data/builder.json')).toBeNull();
    expect(await rb.readText('taxonomy/data/grower.json')).not.toBeNull();
    expect(await ra.readText('taxonomy/data/grower.json')).toBeNull();
    await expect(ra.readText(`../${B.dir}/topic.json`)).rejects.toMatchObject({ code: 'pack_path_invalid' });
  });

  it('the AI pack is not involved: the data root is unset, and neither .aitriad.json nor a path outside the two packs is read', async () => {
    expect(process.env.AI_TRIAD_DATA_ROOT).toBeUndefined();
    const read: string[] = [];
    const promises = vi.spyOn(fs.promises, 'readFile');
    await load(A); await load(B);
    for (const call of promises.mock.calls) read.push(String(call[0]));
    expect(read.length).toBeGreaterThan(1);
    for (const p of read) {
      expect(p.replace(/\\/g, '/'), p).toMatch(/__fixtures__\/two-pack\/pack-[ab]\//);
      expect(p).not.toContain('.aitriad.json');
    }
    expect(warnings).toEqual([]);
  });
});

// ── Part 2 (t/2202): the taxonomy loaded through the context-taking loader ───────────────────────────────────────────────────────────────────────────────────
// Debate Engine approves these assertions (t/2203, p/264#58). The loader reads fixed file names besides the manifest's (edges.json, embeddings.json, synthetic/,
// policy_actions.json, lineage_categories.json): the fixtures have none of them, so each is absent and the loader's empty defaults must be the SAME for both packs.

describe('the taxonomy of two packs loaded in one process (t/2202 part 2)', () => {
  let savedRoot: string | undefined;
  beforeEach(() => { savedRoot = process.env.AI_TRIAD_DATA_ROOT; delete process.env.AI_TRIAD_DATA_ROOT; });
  afterEach(() => { if (savedRoot !== undefined) process.env.AI_TRIAD_DATA_ROOT = savedRoot; });

  function expectOwnTaxonomy(tax: TopicTaxonomy, own: PackSpec, other: PackSpec): void {
    expect(Object.keys(tax.camps)).toEqual(Object.keys(own.camps));
    for (const [key, prefix] of Object.entries(own.camps)) {
      const nodes = tax.camps[key].nodes;
      expect(nodes.length, key).toBe(3);
      for (const n of nodes) expect(n.id.startsWith(`${prefix}-`), `${key}: ${n.id}`).toBe(true);
      expect(nodes.map((n) => n.id), key).toEqual(['desires', 'beliefs', 'intentions'].map((c, i) => `${prefix}-${c}-00${i + 1}`));
    }
    for (const otherKey of Object.keys(other.camps)) expect(tax.camps[otherKey], otherKey).toBeUndefined();
    const everyId = Object.values(tax.camps).flatMap((c) => c.nodes.map((n) => n.id)).concat(tax.situations.nodes.map((n) => n.id));
    for (const prefix of Object.values(other.camps)) expect(everyId.some((id) => id.startsWith(`${prefix}-`)), prefix).toBe(false);
    for (const prefix of aiPrefixes) expect(everyId.some((id) => id.startsWith(`${prefix}-`)), prefix).toBe(false);
    expect(tax.situations.nodes.map((n) => n.id)).toEqual(['sit-001', 'sit-002']);
    for (const sit of tax.situations.nodes) expect(Object.keys(sit.interpretations).sort(), sit.id).toEqual(Object.keys(own.camps).sort());
    expect(JSON.stringify(tax)).not.toContain(other.id);
    expect(JSON.stringify(tax)).toContain(own.id);
  }

  it('A then B, B then A, and A, B, A, B: each taxonomy holds only its own camps, node ids and situations', () => {
    expectOwnTaxonomy(loadTaxonomyFor(contextOf(A)), A, B);
    expectOwnTaxonomy(loadTaxonomyFor(contextOf(B)), B, A);
    expectOwnTaxonomy(loadTaxonomyFor(contextOf(B)), B, A);
    expectOwnTaxonomy(loadTaxonomyFor(contextOf(A)), A, B);
    for (const [p, q] of [[A, B], [B, A], [A, B], [B, A], [A, B]] as const) expectOwnTaxonomy(loadTaxonomyFor(contextOf(p)), p, q);
  });

  it('two loaded taxonomies held at once do not share objects or change each other (loading B does not touch A)', () => {
    const a1 = loadTaxonomyFor(contextOf(A));
    const before = JSON.stringify(a1);
    const b = loadTaxonomyFor(contextOf(B));
    const a2 = loadTaxonomyFor(contextOf(A));
    expect(JSON.stringify(a1)).toBe(before);
    expect(JSON.stringify(a2)).toBe(before);
    expect(a1).not.toBe(a2);
    expect(a1.camps).not.toBe(b.camps);
    expect(a1.camps[Object.keys(A.camps)[0]]).not.toBe(a2.camps[Object.keys(A.camps)[0]]);
    expectOwnTaxonomy(b, B, A);
  });

  it('the camp file named differently from its key (steward-camp.json) and the situations file not called situations.json are read by the names the manifest gives', () => {
    const a = loadTaxonomyFor(contextOf(A));
    expect(a.camps.steward.nodes.map((n) => n.id)).toEqual(['stw-desires-001', 'stw-beliefs-002', 'stw-intentions-003']);
    const b = loadTaxonomyFor(contextOf(B));
    expect(b.situations.nodes.map((n) => n.id)).toEqual(['sit-001', 'sit-002']);
    expect(b.situations.nodes[0].label).toContain('Orchard Trade');
  });

  it('a camp key or prefix of the other pack, or of the AI pack, loads nothing here; the files the fixtures do not have are empty for both packs', () => {
    for (const [p, q] of [[A, B], [B, A]] as const) {
      const tax = loadTaxonomyFor(contextOf(p));
      for (const key of [...Object.keys(q.camps), ...aiKeys]) expect(tax.camps[key], key).toBeUndefined();
      expect(tax.edges ?? null, p.dir).toBeNull();
      // pack A has a small embeddings file (3 nodes of its own, 384-dim; t/2163's readiness canary reads it); pack B has none
      expect(Object.keys(tax.embeddings ?? {}), p.dir).toEqual(p === A ? ['bld-desires-001', 'bld-beliefs-002', 'stw-desires-001'] : []);
      for (const e of Object.values(tax.embeddings ?? {})) expect(e.vector).toHaveLength(384);
    }
  });

  it('the policy registry is the file each manifest names: pack B names trade-measures.json (and has a decoy policy_actions.json), pack A has the module off and reads none', () => {
    const a = loadTaxonomyFor(contextOf(A));
    const b = loadTaxonomyFor(contextOf(B));
    expect(a.policyRegistry).toEqual([]);
    expect(b.policyRegistry.map((p) => p.id)).toEqual(['pol-001', 'pol-002']);
    expect(b.policyRegistry[1].source_povs).toEqual(['crt', 'brk']);
    expect(contextOf(A).policyActionsFile()).toBeUndefined();
    expect(contextOf(B).policyActionsFile()?.replace(/\\/g, '/')).toMatch(/pack-b\/taxonomy\/data\/trade-measures\.json$/);
    // A loaded again after B still reads none: the registry is not carried between loads
    expect(loadTaxonomyFor(contextOf(A)).policyRegistry).toEqual([]);
  });

  it('each taxonomy holds all of its own nodes and no others: allNodesById has 3 per camp plus the situations, per pack', () => {
    for (const p of [A, B]) {
      const tax = loadTaxonomyFor(contextOf(p));
      const ids = [...(tax.allNodesById instanceof Map ? tax.allNodesById.keys() : Object.keys(tax.allNodesById))];
      expect(ids.length, p.dir).toBe(Object.keys(p.camps).length * 3 + 2);
    }
  });

  it('a path that leaves the pack is refused by the context before any read (assertPackPath)', () => {
    expect(() => contextOf(A).resolve('../pack-b/topic.json')).toThrow();
    expect(() => contextOf(A).resolve('/etc/passwd')).toThrow();
    expect(contextOf(A).resolve('taxonomy/data/builder.json').replace(/\\/g, '/')).toContain('/pack-a/');
  });

  it('a folder the app has switched to is read from the pack of the context, and a folder outside the pack is refused', () => {
    expect(() => loadTaxonomyFor(contextOf(A), { taxonomyDir: '../pack-b/taxonomy/data' })).toThrow(/relative directory inside the pack|pack_path_invalid/);
    expect(() => loadTaxonomyFor(contextOf(A), { taxonomyDir: '/etc' })).toThrow();
    const empty = loadTaxonomyFor(contextOf(A), { taxonomyDir: 'conflicts' });
    for (const c of Object.values(empty.camps)) expect(c.nodes).toEqual([]);
    expect(empty.situations.nodes).toEqual([]);
  });

  it('it needs no data root: with AI_TRIAD_DATA_ROOT unset and a hostile value for it set, the result is the same', () => {
    const clean = JSON.stringify(loadTaxonomyFor(contextOf(A)));
    process.env.AI_TRIAD_DATA_ROOT = path.join(FIXTURES, 'pack-b');
    expect(JSON.stringify(loadTaxonomyFor(contextOf(A)))).toBe(clean);
  });
});

// t/2809 (phase 4 B, B5a): the wording and intro files join the two-pack test. Each pack ships its own wording slots (camp voices keyed by its own camps, worked
// examples naming its own node-id prefix) and intro copy; loaded through the tolerant loader in one process, neither sees the other's, and neither carries AI wording.
describe('the wording and intro of two packs in one process (t/2809)', () => {
  let savedRoot: string | undefined;
  beforeEach(() => { savedRoot = process.env.AI_TRIAD_DATA_ROOT; delete process.env.AI_TRIAD_DATA_ROOT; warnings.length = 0; });
  afterEach(() => { if (savedRoot === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedRoot; });

  const factsOf = (pack: PackSpec) => ({ campKeys: Object.keys(pack.camps), prefixes: Object.values(pack.camps) });
  const AI_WORDS = /\b(accelerationist|safetyist|skeptic|AI policy|Rosetta|Triad)\b/i;
  const wordingOn = (pack: PackSpec): Promise<unknown> => readJson(pack, 'wording/wording.json');
  const introOn = (pack: PackSpec): Promise<unknown> => readJson(pack, 'wording/intro.json');

  it('each pack wording and intro files pass the strict check against its own camps and fail against the other pack camps', async () => {
    for (const [own, other] of [[A, B], [B, A]] as const) {
      expect(checkWording(await wordingOn(own), factsOf(own)), own.dir).toEqual([]);
      expect(checkIntro(await introOn(own), factsOf(own).campKeys), own.dir).toEqual([]);
      expect(checkWording(await wordingOn(own), factsOf(other)).length, `${own.dir} wording against ${other.dir}`).toBeGreaterThan(0);
      expect(checkIntro(await introOn(own), factsOf(other).campKeys).length, `${own.dir} intro against ${other.dir}`).toBeGreaterThan(0);
    }
  });

  it('the loader reads each pack own slots and intro fields: camp voices keyed by its camps, no warning, nothing of the other pack or the AI pack', async () => {
    for (const pack of [A, B, A, B]) {
      const ctx = await load(pack);
      expect(Object.keys(ctx.wording('campVoice') ?? {}).sort(), pack.dir).toEqual(Object.keys(pack.camps).sort());
      expect(Object.keys(ctx.intro.voices ?? {}).sort(), pack.dir).toEqual(Object.keys(pack.camps).sort());
      const text = JSON.stringify([ctx.wordingSlots, ctx.intro, ctx.summary]);
      expect(text, pack.dir).not.toMatch(AI_WORDS);
      const other = pack === A ? B : A;
      for (const key of Object.keys(other.camps)) expect(text, `${pack.dir} must not name ${key}`).not.toContain(key);
      for (const prefix of Object.values(other.camps)) expect(text, `${pack.dir} must not use the prefix ${prefix}-`).not.toContain(`${prefix}-`);
    }
    expect(warnings).toEqual([]);
  });

  it('interleaved loaders keep their own values: a load returns what the first load of that pack returned, and mutating a returned value changes nothing', async () => {
    const first = new Map<string, string>();
    for (const pack of [A, B, B, A, A, B]) {
      const ctx = await load(pack);
      const snap = JSON.stringify([ctx.wordingSlots, ctx.intro, ctx.summary]);
      if (!first.has(pack.dir)) first.set(pack.dir, snap); else expect(snap, pack.dir).toBe(first.get(pack.dir));
      const voices = ctx.wording('campVoice') as Record<string, string>;
      voices[Object.keys(pack.camps)[0]] = 'MUTATED';
    }
    expect((await load(A)).wording('campVoice')?.[Object.keys(A.camps)[0]]).not.toBe('MUTATED');
  });

  it('a pack with no wording of its own reads empty and gets the neutral copy from its name, summary and camps, with no words of another pack', async () => {
    const bare = createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(A.root, 'topic.json'), 'utf8')), 'pack-a'), { packRoot: A.root });
    expect(bare.wordingSlots).toEqual({});
    expect(bare.intro).toEqual({});
    const neutral = neutralCopy({ name: bare.name, summary: bare.summary, campLabels: bare.camps.map((c) => c.label) });
    expect(JSON.stringify(neutral)).not.toMatch(AI_WORDS);
    for (const key of Object.keys(B.camps)) expect(JSON.stringify(neutral).toLowerCase()).not.toContain(key);
    expect(neutral.steps[1].text).toContain('Three perspectives');
  });

  it('a wording file that names the node-id prefix of the other pack is read as absent for that slot, with a warning, not served', async () => {
    const wordingA = await wordingOn(A) as { wordingFormat: number; slots: Record<string, unknown> };
    const poisoned = { ...wordingA, slots: { ...wordingA.slots, workedExamples: { 'pov-aphorism': `Example: [${Object.values(B.camps)[0]}-beliefs-001] is one line.` } } };
    const reader = { readText: async (p: string) => (p === 'wording/wording.json' ? JSON.stringify(poisoned) : await createFsTopicReader(A.root).readText(p)) };
    const seen: string[] = [];
    const ctx = await createTopicLoader(reader, { packRoot: A.root, warn: (_l, m) => { seen.push(m); } }).load();
    expect(ctx.wording('workedExamples')).toBeUndefined();
    expect(ctx.wording('campVoice')).toBeDefined();
    expect(seen.some((m) => m.includes('workedExamples'))).toBe(true);
  });
});

// t/2804 (phase 4 B, B2): pack-a is the full pack. Besides its manifest, taxonomy and wording it holds what stage 6 and the debate path read: two source documents (a folder
// each: metadata.json and snapshot.md), one summary of one of them and one debate in the current session format. pack-b stays the sparse pack on purpose (no embeddings,
// no sources, no summary, no debate): topics that have no derived files must keep an example. The formats are the ones the code reads today (sources: lib/debate/evidenceRetriever.ts,
// summaries: lib/sourceIndex/evidenceUnion.ts, debates: lib/debate/schemas.ts DebateSessionSchema); none of the three has a strict schema, so the checks here are the pack's own.
describe('pack-a holds sources, a summary and a debate of its own, and pack-b stays sparse (t/2804)', () => {
  const ctxA = contextOf(A);
  const ctxB = contextOf(B);
  const readFile = (pack: PackSpec, rel: string): string => fs.readFileSync(path.join(pack.root, ...rel.split('/')), 'utf8');
  const json = (pack: PackSpec, rel: string): Record<string, unknown> => JSON.parse(readFile(pack, rel)) as Record<string, unknown>;
  const AI_WORD = new RegExp('accelerationist|safetyist|skeptic|AI policy|Rosetta|Triad', 'i');
  const SOURCES = ['tide-array-costs-2026', 'harbour-survey-2026'];
  const SUMMARY = 'summaries/tide-array-costs-2026.json';
  const DEBATE = 'debates/debate-00000000-0000-4000-8000-0000000000a1.json';
  const nodeIdsIn = (text: string): string[] => [...text.matchAll(new RegExp('[a-z]{2,6}-(?:desires|beliefs|intentions)-[0-9]{3}', 'g'))].map((m) => m[0]);

  it('two source documents: metadata with an id, a title and a url, a snapshot of at least 100 words, folder name equal to the id', () => {
    for (const id of SOURCES) {
      const meta = json(A, `sources/${id}/metadata.json`);
      expect(meta.id).toBe(id);
      expect(typeof meta.title).toBe('string');
      expect(String(meta.url)).toMatch(new RegExp('^https://example[.]invalid/'));
      const snapshot = readFile(A, `sources/${id}/snapshot.md`);
      expect(snapshot.split(new RegExp('\\s+')).filter(Boolean).length, id).toBeGreaterThanOrEqual(100);
      for (const tag of meta.pov_tags as string[]) expect(ctxA.campByKey(tag), `${id} pov_tags ${tag}`).toBeDefined();
    }
  });

  it('the summary: its doc_id is a source, its key points sit under the pack\'s camp keys and name nodes of that camp, and it yields evidence links', () => {
    const summary = json(A, SUMMARY);
    expect(SOURCES).toContain(summary.doc_id);
    const byCamp = summary.pov_summaries as Record<string, { key_points: { taxonomy_node_id: string }[] }>;
    expect(Object.keys(byCamp).sort()).toEqual([...ctxA.campKeys].sort());
    for (const [camp, { key_points }] of Object.entries(byCamp)) {
      expect(key_points.length, camp).toBeGreaterThan(0);
      for (const kp of key_points) expect(ctxA.campOfNodeId(kp.taxonomy_node_id), `${camp}: ${kp.taxonomy_node_id}`).toBe(ctxA.campByKey(camp));
    }
    expect(extractSummaryEvidenceLinks(summary as never).length).toBeGreaterThan(0);
  });

  it('an unmapped concept carries its per-camp text in the camp map of ADR-0005 section 7, read through readCampRecord, one entry per camp', () => {
    const [concept] = json(A, SUMMARY).unmapped_concepts as Record<string, unknown>[];
    const r = readCampRecord(ctxA, 'summary.unmapped_concept', concept);
    expect(r.form).toBe('camp-map');
    expect(Object.keys(r.values).sort()).toEqual([...ctxA.campKeys].sort());
    expect(readCampRecord(ctxB, 'summary.unmapped_concept', concept).form).toBe('none');
  });

  it('the debate passes DebateSessionSchema, seats exactly the pack\'s camps, and every reference is a node of the pack', () => {
    const session = json(A, DEBATE);
    expect(DebateSessionSchema.safeParse(session).success).toBe(true);
    expect((session.active_povers as string[]).sort()).toEqual([...ctxA.campKeys].sort());
    for (const e of session.transcript as { speaker: string; taxonomy_refs: { node_id: string }[] }[]) {
      expect(ctxA.campByKey(e.speaker), e.speaker).toBeDefined();
      for (const ref of e.taxonomy_refs) expect(ctxA.isNodeId(ref.node_id), ref.node_id).toBe(true);
    }
  });

  it('every node id the added files name is a node of pack-a taxonomy, and none is valid for pack-b: the documents FAIL pack-b\'s checks', () => {
    const own = new Set<string>();
    for (const f of ['builder.json', 'steward-camp.json', 'witness.json']) for (const n of (json(A, `taxonomy/data/${f}`).nodes as { id: string }[])) own.add(n.id);
    const text = [SUMMARY, DEBATE].map((f) => readFile(A, f)).join('\n');
    const ids = nodeIdsIn(text);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) { expect(own.has(id), id).toBe(true); expect(ctxB.isNodeId(id), id).toBe(false); }
  });

  it('nothing added carries an AI camp key, label or the AI domain phrase', () => {
    const files = [SUMMARY, DEBATE, ...SOURCES.flatMap((id) => [`sources/${id}/metadata.json`, `sources/${id}/snapshot.md`])];
    for (const f of files) expect(readFile(A, f), f).not.toMatch(AI_WORD);
  });

  it('pack-b stays the sparse pack: no sources, summaries, debates or embeddings', () => {
    for (const rel of ['sources', 'summaries', 'debates', 'taxonomy/data/embeddings.json']) expect(fs.existsSync(path.join(B.root, ...rel.split('/'))), rel).toBe(false);
    expect(fs.existsSync(path.join(A.root, 'taxonomy', 'data', 'embeddings.json'))).toBe(true);
  });

  it('the pack stays small', () => {
    const size = (dir: string): number => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
    expect(size(A.root)).toBeLessThan(120 * 1024);
  });
});
