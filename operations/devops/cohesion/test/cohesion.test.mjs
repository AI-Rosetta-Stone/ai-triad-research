// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133: unit tests for the pieces of the cohesion tool that need no repo: schemas, finding id, clusters, the Louvain interface,
// scope and module resolution, config sanity, and the contract with lib/partition-replay.
// Run: node --test operations/devops/cohesion/test/cohesion.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertValid, findingId, loadSchema, validate } from '../contracts.mjs';
import { changeClusters, jaccard, lowOverlapPairs } from '../clusters.mjs';
import { loadGraphologyLouvain, runLouvain, toPartition } from '../louvain.mjs';
import { makeScope } from '../scope.mjs';
import { pythonEdges, tokenTable } from '../collect.mjs';
import { analyzeAst, buildGraph } from '../ts-graph.mjs';
import { canonical, loadConfig } from '../util.mjs';
import { replayPartition } from '../lib/partition-replay/partition-replay.mjs';
import tinyLouvain from './helpers/tiny-louvain.mjs';

const { config } = loadConfig();

// The records of the spec's Contracts section (field values illustrative there, fixed here).
const candidate = {
  id: 'c41f9e2a07bd', kind: 'split', files: ['lib/debate/orchestration.ts'], commit: 'eb183cf',
  signals: { lines: 1453, changeClusters: [{ symbols: ['runPhase', 'advancePhase'], tickets: 14 }, { symbols: ['buildTranscript'], tickets: 9 }], clusterOverlap: 0.12, modularity: 0.41, fanIn: 22, editSetWeight: 31966 },
  baselinePartition: [{ symbols: ['runPhase', 'advancePhase'] }, { symbols: ['buildTranscript'] }],
};
const proposal = {
  candidateId: 'c41f9e2a07bd', verdict: 'split', responsibilities: [{ name: 'phase control', symbols: ['runPhase', 'advancePhase'] }],
  partition: [{ targetPath: 'lib/debate/orchestration/phases.ts', symbols: ['runPhase', 'advancePhase'] }], predictedCrossRefs: 4, rationale: 'Phase control changes with 14 tickets; transcript building with 9.',
};
const replay = { candidateId: 'c41f9e2a07bd', partitionSource: 'judge', heldOutTickets: 14, readCostChange: -0.18, interval90: [-0.27, -0.08], randomPercentile: 97, beatsBaseline: true, verdict: 'pass' };

test('the three schemas accept the spec records', () => {
  assertValid('candidate', candidate, 't');
  assertValid('proposal', proposal, 't');
  assertValid('replay-result', replay, 't');
  assertValid('proposal', { ...proposal, verdict: 'no_action', responsibilities: [], partition: [], predictedCrossRefs: 0, rationale: 'The file is cohesive: every ticket edits it as a whole.' }, 't');
});

test('the schemas reject what the checks must drop', () => {
  const bad = (name, v, re) => assert.throws(() => assertValid(name, v, 'x'), (e) => e.name === 'ActionableError' && re.test(e.message));
  bad('candidate', { ...candidate, kind: 'size' }, /one of/);
  bad('candidate', { ...candidate, id: 'XYZ' }, /does not match/);
  bad('candidate', { ...candidate, extra: 1 }, /unexpected property "extra"/);
  bad('candidate', { ...candidate, files: [] }, /fewer than 1/);
  bad('candidate', { ...candidate, signals: { lines: 3 } }, /editSetWeight/);
  bad('proposal', { ...proposal, verdict: 'refactor' }, /one of/);
  bad('proposal', { ...proposal, predictedCrossRefs: 1.5 }, /integer/);
  bad('proposal', { ...proposal, rationale: Array(121).fill('word').join(' ') }, /does not match/);
  bad('proposal', { candidateId: proposal.candidateId }, /missing required property/);
  bad('replay-result', { ...replay, verdict: 'maybe' }, /one of/);
  bad('replay-result', { ...replay, interval90: [1] }, /fewer than 2/);
  assert.ok(validate(loadSchema('replay-result'), { ...replay, randomPercentile: 101 }).length === 1);
  assertValid('proposal', { ...proposal, rationale: Array(120).fill('word').join(' ') }, 't');
});

test('a record produced by lib/partition-replay validates against the replay schema', () => {
  const symbols = [{ name: 'a', lines: 10 }, { name: 'b', lines: 20 }, { name: 'c', lines: 30 }, { name: 'd', lines: 40 }];
  const tickets = Array.from({ length: 8 }, (_, i) => ({ id: `t/${i}`, symbols: ['a'] }));
  const rec = replayPartition({ candidateId: 'c41f9e2a07bd', partitionSource: 'baseline', symbols, partition: [{ symbols: ['a', 'b'] }, { symbols: ['c', 'd'] }], tickets, model: {}, config: config.costModel, warn: () => {} });
  assertValid('replay-result', rec, 'replay');
  const floor = replayPartition({ candidateId: 'c41f9e2a07bd', partitionSource: 'baseline', symbols, partition: [{ symbols: ['a', 'b'] }, { symbols: ['c', 'd'] }], tickets: tickets.slice(0, 3), model: {}, config: config.costModel, warn: () => {} });
  assert.equal(floor.verdict, 'watchlist');
  assertValid('replay-result', floor, 'replay');
});

test('finding id: hash of kind, sorted paths and sorted symbols; order and duplicates do not matter; any of the three changes it', () => {
  const a = findingId({ kind: 'split', paths: ['b.ts', 'a.ts'], symbols: ['y', 'x'] });
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(a, findingId({ kind: 'split', paths: ['a.ts', 'b.ts', 'a.ts'], symbols: ['x', 'y', 'x'] }));
  assert.notEqual(a, findingId({ kind: 'merge', paths: ['a.ts', 'b.ts'], symbols: ['x', 'y'] }));
  assert.notEqual(a, findingId({ kind: 'split', paths: ['a.ts'], symbols: ['x', 'y'] }));
  assert.notEqual(a, findingId({ kind: 'split', paths: ['a.ts', 'b.ts'], symbols: ['x'] }));
  assert.notEqual(findingId({ kind: 'split', paths: ['ab'], symbols: ['c'] }), findingId({ kind: 'split', paths: ['a'], symbols: ['bc'] }));
});

test('change clusters: identical ticket sets join, disjoint ones separate, noise is dropped; overlap is Jaccard', () => {
  const S = (...t) => new Set(t);
  assert.equal(jaccard(S(1, 2, 3), S(2, 3, 4)), 0.5);
  assert.equal(jaccard(S(), S()), 0);
  const m = new Map([['a', S(1, 2, 3, 4)], ['b', S(1, 2, 3, 4)], ['c', S(5, 6, 7)], ['d', S(5, 6, 8)], ['lonely', S(9)]]);
  const cl = changeClusters(m, { joinJaccard: 0.5, minClusterTickets: 3 });
  assert.deepEqual(cl.map((c) => c.symbols), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(cl[0].tickets, [1, 2, 3, 4]);
  assert.deepEqual(lowOverlapPairs(cl, 0.2), [{ i: 0, j: 1, overlap: 0 }]);
  assert.deepEqual(lowOverlapPairs(changeClusters(new Map([['a', S(1, 2, 3)], ['b', S(1, 2, 3, 4, 5)]]), { joinJaccard: 0.9, minClusterTickets: 3 }), 0.2), []);
});

test('louvain interface: runLouvain validates the result, toPartition places every node once and gathers isolates', () => {
  const nodes = ['a', 'b', 'c', 'd', 'e'];
  const edges = [{ a: 'a', b: 'b', weight: 1 }, { a: 'c', b: 'd', weight: 1 }];
  const stub = () => ({ communities: { a: 0, b: 0, c: 1, d: 1, e: 2 }, modularity: 0.5 });
  const r = runLouvain(stub, { nodes, edges, seed: 1 });
  const degree = new Map([['a', 1], ['b', 1], ['c', 1], ['d', 1]]);
  assert.deepEqual(toPartition(nodes, r.communities, degree), [{ symbols: ['a', 'b'] }, { symbols: ['c', 'd'] }, { symbols: ['e'] }]);
  assert.throws(() => runLouvain(() => ({ communities: { a: 0 }, modularity: 0 }), { nodes, edges, seed: 1 }), (e) => e.name === 'ActionableError');
  assert.throws(() => runLouvain(() => ({ communities: Object.fromEntries(nodes.map((n) => [n, 0])), modularity: NaN }), { nodes, edges, seed: 1 }), (e) => e.name === 'ActionableError');
});

test('the in-repo test Louvain finds two cliques, is deterministic, and handles an edgeless graph', () => {
  const nodes = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'];
  const edges = [['a1', 'a2'], ['a1', 'a3'], ['a2', 'a3'], ['b1', 'b2'], ['b1', 'b3'], ['b2', 'b3'], ['a3', 'b1']].map(([a, b]) => ({ a, b, weight: 1 }));
  const r = tinyLouvain({ nodes, edges });
  assert.equal(r.communities.a1, r.communities.a3);
  assert.equal(r.communities.b1, r.communities.b3);
  assert.notEqual(r.communities.a1, r.communities.b1);
  assert.ok(r.modularity > 0.3);
  assert.equal(JSON.stringify(tinyLouvain({ nodes, edges })), JSON.stringify(r));
  assert.equal(tinyLouvain({ nodes, edges: [] }).modularity, 0);
});

let HAS_GRAPHOLOGY = true;
try { await import('graphology'); await import('graphology-communities-louvain'); } catch { HAS_GRAPHOLOGY = false; }
const needGraphology = { skip: !HAS_GRAPHOLOGY && 'graphology or graphology-communities-louvain is not installed (run pnpm install in the checkout)' };

test('graphology adapter (live, real graphology + graphology-communities-louvain): two cliques, weights, determinism, isolates', needGraphology, async () => {
  const louvain = await loadGraphologyLouvain();
  const nodes = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'lone'];
  const clique = (xs) => xs.flatMap((x, i) => xs.slice(i + 1).map((y) => ({ a: x, b: y, weight: 1 })));
  const edges = [...clique(['a1', 'a2', 'a3']), ...clique(['b1', 'b2', 'b3']), { a: 'a3', b: 'b1', weight: 0.1 }];
  const r = runLouvain(louvain, { nodes, edges, seed: 7 });
  assert.equal(r.communities.a1, r.communities.a3);
  assert.equal(r.communities.b1, r.communities.b3);
  assert.notEqual(r.communities.a1, r.communities.b1);
  assert.ok(r.modularity > 0.4 && r.modularity < 1, `modularity ${r.modularity}`);
  assert.equal(JSON.stringify(runLouvain(louvain, { nodes, edges, seed: 7 })), JSON.stringify(r), 'same seed, same answer');
  // Repeated edges add their weights; a self loop and a zero weight are ignored; a graph with no usable edge puts every node alone.
  const dup = runLouvain(louvain, { nodes: ['x', 'y', 'z'], edges: [{ a: 'x', b: 'y', weight: 1 }, { a: 'y', b: 'x', weight: 1 }, { a: 'z', b: 'z', weight: 5 }, { a: 'y', b: 'z', weight: 0 }], seed: 1 });
  assert.equal(dup.communities.x, dup.communities.y);
  const none = runLouvain(louvain, { nodes: ['p', 'q'], edges: [], seed: 1 });
  assert.deepEqual(none, { communities: { p: 0, q: 1 }, modularity: 0 });
  // resolution is passed through: a high resolution never gives fewer communities than a low one on the same graph.
  const count = (res) => new Set(Object.values(runLouvain(louvain, { nodes, edges, seed: 7, resolution: res }).communities)).size;
  assert.ok(count(5) >= count(0.2));
});

test('config: ticket regex, scope, test patterns and paired tests', () => {
  const re = new RegExp(config.ticketRegex, 'gi');
  assert.deepEqual([...'fix t/1133 and T/7, not at/12 or x/t/9'.matchAll(re)].map((m) => `${config.ticketIdPrefix}${m[1]}`), ['t/1133', 't/7']);
  assert.equal(config.costModel.openChargeLines, 50);
  assert.equal(config.ceilings.exemptions['taxonomy-editor/src/server/storage/githubAPIBackend.ts'], 2169);
  const s = makeScope(config);
  assert.equal(s.isSource('lib/debate/engine.ts'), true);
  assert.equal(s.isSource('lib/debate/engine.test.ts'), false);
  assert.equal(s.isTest('lib/debate/engine.test.ts'), true);
  assert.equal(s.isTest('lib/debate/__tests__/x.ts'), true);
  assert.equal(s.isSource('node_modules/x/y.ts'), false);
  assert.equal(s.isSource('ai-triad-data/x.py'), false);
  assert.equal(s.isSource('summary-viewer/src/a.ts'), false);
  assert.equal(s.isSource('scripts/AITriad/Public/Get-X.ps1'), true);
  assert.equal(s.isSource('types.d.ts'), false);
  assert.equal(s.isSource('tools/x.mjs'), false);
  const set = new Set(['lib/a.ts', 'lib/a.test.ts', 'lib/__tests__/a.test.tsx', 'lib/b.ts', 'lib/dir/index.ts', 'taxonomy-editor/src/renderer/x.ts']);
  assert.deepEqual(s.pairedTests('lib/a.ts', set), ['lib/__tests__/a.test.tsx', 'lib/a.test.ts']);
  assert.deepEqual(s.pairedTests('lib/b.ts', set), []);
  assert.equal(s.resolveModule('lib/b.ts', './a', set), 'lib/a.ts');
  assert.equal(s.resolveModule('lib/b.ts', './dir', set), 'lib/dir/index.ts');
  assert.equal(s.resolveModule('lib/b.ts', './a.js', set), 'lib/a.ts');
  assert.equal(s.resolveModule('lib/b.ts', 'zod', set), null);
  assert.equal(s.resolveModule('lib/b.ts', '@lib/a', set), 'lib/a.ts');
  assert.equal(s.resolveModule('taxonomy-editor/src/main.ts', '@renderer/x', set), 'taxonomy-editor/src/renderer/x.ts');
  assert.deepEqual(s.resolveModule('lib/b.ts', './missing', set), { unresolved: './missing' });
});

test('canonical sorts object keys at every depth and keeps array order', () => {
  assert.equal(JSON.stringify(canonical({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: 0 } })), '{"a":{"c":0,"d":[3,{"x":2,"y":1}]},"b":1}');
});

test('ts-graph: names resolve through a two-level barrel, a namespace import and a default export (hand-built ASTs)', () => {
  const loc = (l) => ({ start: { line: l, column: 0 }, end: { line: l + 1, column: 1 } });
  const fn = (name, l, body = []) => ({ type: 'FunctionDeclaration', id: { type: 'Identifier', name }, loc: loc(l), body: { type: 'BlockStatement', body } });
  const id = (name) => ({ type: 'Identifier', name });
  const call = (name) => ({ type: 'ExpressionStatement', expression: { type: 'CallExpression', callee: id(name), arguments: [] } });
  const exported = (d) => ({ type: 'ExportNamedDeclaration', declaration: d, specifiers: [], source: null, loc: d.loc });
  const text = '\n'.repeat(40);
  const parse = (body) => analyzeAst({ body, comments: [] }, text);
  const infos = new Map([
    ['lib/x/core.ts', parse([exported(fn('core', 1)), exported(fn('other', 3))])],
    ['lib/x/impl.ts', parse([{ type: 'ExportDefaultDeclaration', declaration: fn('impl', 1), loc: loc(1) }])],
    ['lib/x/inner.ts', parse([{ type: 'ExportAllDeclaration', source: { value: './core' }, exported: null }])],
    ['lib/x/index.ts', parse([{ type: 'ExportAllDeclaration', source: { value: './inner' }, exported: null }, { type: 'ExportNamedDeclaration', declaration: null, specifiers: [{ exported: id('impl'), local: id('default') }], source: { value: './impl' } }])],
    ['lib/user.ts', parse([
      { type: 'ImportDeclaration', source: { value: './x' }, specifiers: [{ type: 'ImportSpecifier', imported: id('core'), local: id('core') }, { type: 'ImportSpecifier', imported: id('impl'), local: id('impl') }] },
      { type: 'ImportDeclaration', source: { value: './x' }, specifiers: [{ type: 'ImportNamespaceSpecifier', local: id('X') }] },
      exported(fn('run', 5, [call('core'), call('impl'), { type: 'ExpressionStatement', expression: { type: 'MemberExpression', object: id('X'), property: id('other'), computed: false } }])),
    ])],
  ]);
  const set = new Set(infos.keys());
  const scope = makeScope(config);
  const warned = [];
  const g = buildGraph(infos, (from, spec) => scope.resolveModule(from, spec, set), (m) => warned.push(m));
  assert.deepEqual(warned, []);
  assert.deepEqual(g.symbolEdges.map((e) => e.join('>')).sort(), ['lib/user.ts>run>lib/x/core.ts>core', 'lib/user.ts>run>lib/x/core.ts>other', 'lib/user.ts>run>lib/x/impl.ts>impl']);
  assert.deepEqual([...g.files.get('lib/user.ts').keys()].sort(), ['lib/x/core.ts', 'lib/x/impl.ts']);
  assert.equal(g.importers.has('lib/x/index.ts'), false);
  assert.deepEqual([...g.barrels].sort(), ['lib/x/index.ts', 'lib/x/inner.ts']);
});

test('ts-graph: an unresolvable relative import is a WARN, and the reference is dropped', () => {
  const info = analyzeAst({ body: [{ type: 'ImportDeclaration', source: { value: './gone' }, specifiers: [{ type: 'ImportDefaultSpecifier', local: { type: 'Identifier', name: 'g' } }] }], comments: [] }, '');
  const warned = [];
  const scope = makeScope(config);
  const set = new Set(['a.ts']);
  const g = buildGraph(new Map([['a.ts', info]]), (f, s) => scope.resolveModule(f, s, set), (m) => warned.push(m));
  assert.equal(warned.length, 1);
  assert.match(warned[0], /unresolved import "\.\/gone" in a\.ts/);
  assert.equal(g.files.size, 0);
});

test('powershell and python token tables: call edges from a token match, dynamic-call share, python imports', () => {
  const ps = 'function A-One {\n  B-Two\n}\nfunction B-Two {\n  & $x\n  Invoke-Expression "y"\n}\nfunction C-Three {\n}\n';
  const t = tokenTable('ps', ps, [{ name: 'A-One', startLine: 1, endLine: 3 }, { name: 'B-Two', startLine: 4, endLine: 7 }, { name: 'C-Three', startLine: 8, endLine: 9 }]);
  assert.deepEqual(t.calls, [['A-One', 'B-Two']]);
  assert.equal(t.unresolvedCallShare, 2 / 3);
  const py = tokenTable('py', 'def a():\n    b()\n\ndef b():\n    pass\n', [{ name: 'a', startLine: 1, endLine: 2 }, { name: 'b', startLine: 4, endLine: 5 }, { name: 'a.inner', startLine: 2, endLine: 2 }]);
  assert.deepEqual(py.calls, [['a', 'b']]);
  assert.deepEqual(py.symbols.map((s) => s.name), ['a', 'b']);
  const set = new Set(['pkg/util.py', 'pkg/sub/__init__.py', 'pkg/main.py', 'other.py']);
  assert.deepEqual(pythonEdges('pkg/main.py', 'from . import util\nfrom .sub import thing\nimport other\nimport os\n', set), ['other.py', 'pkg/sub/__init__.py', 'pkg/util.py']);
});

test('config: Refactorer commit identification and docs patterns', () => {
  const body = new RegExp(config.refactorer.bodyRegex, 'i'); const subj = new RegExp(config.refactorer.subjectRegex, 'i');
  assert.ok(body.test('t/1\n\nCo-authored-by: Refactorer (Orca) <main.refactorer@ai-triad-research.orca.local>'));
  assert.ok(body.test('Co-Authored-By: Refactorer (Orca) <x>'));
  assert.ok(!body.test('Co-Authored-By: Tech Lead (Orca) <x>'));
  assert.ok(subj.test('t/1070: measureTs CC 31->9'));
  assert.ok(!subj.test('refactor(ps): decompose Get-Foo below CC 15 (gh#5377)'), 'a bare refactor subject is a human commit');
  const docs = config.docsPatterns.map((r) => new RegExp(r, 'i'));
  assert.ok(docs.some((r) => r.test('docs/guide.html')) && docs.some((r) => r.test('README.md')) && !docs.some((r) => r.test('lib/a.ts')));
});
