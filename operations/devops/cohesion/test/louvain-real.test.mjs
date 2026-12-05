// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1296 (t/1138#8): the shipped Louvain baseline must resolve IN the repo. cohesion.test.mjs uses the in-repo tiny-louvain stub, so nothing
// imported the real graphology packages and Phase 0 run 1 only worked because they were installed outside the repo. This test imports
// louvain.mjs's loadGraphologyLouvain() for real, runs it on a graph with a known answer, and pins the installed versions to the exact
// versions in the root package.json (t/1133#3 condition b).
// Needs `pnpm install --frozen-lockfile --filter ai-triad-research` at the root of THIS checkout (a git worktree has no node_modules of its own).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadGraphologyLouvain, runLouvain } from '../louvain.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const pkg = JSON.parse(fs.readFileSync(`${root}package.json`, 'utf8'));

test('the pinned graphology packages are exact in package.json and the installed versions equal the pins', () => {
  for (const name of ['graphology', 'graphology-communities-louvain']) {
    const pinned = pkg.devDependencies?.[name] ?? pkg.dependencies?.[name];
    assert.match(String(pinned), /^\d+\.\d+\.\d+$/, `${name} must be pinned to an exact version in the root package.json, found ${pinned}`);
    const installed = JSON.parse(fs.readFileSync(`${root}node_modules/${name}/package.json`, 'utf8')).version;
    assert.equal(installed, pinned, `${name}: installed ${installed}, pinned ${pinned}`);
  }
});

test('loadGraphologyLouvain() resolves the real packages in-repo and finds two cliques, deterministically', async () => {
  const louvain = await loadGraphologyLouvain();
  const nodes = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'];
  const edges = [['a1', 'a2'], ['a1', 'a3'], ['a2', 'a3'], ['b1', 'b2'], ['b1', 'b3'], ['b2', 'b3'], ['a3', 'b1']].map(([a, b]) => ({ a, b, weight: 1 }));
  const r = runLouvain(louvain, { nodes, edges, seed: 20261204 }, 'louvain-real test');
  assert.equal(r.communities.a1, r.communities.a3);
  assert.equal(r.communities.b1, r.communities.b3);
  assert.notEqual(r.communities.a1, r.communities.b1);
  assert.ok(r.modularity > 0.3);
  assert.equal(JSON.stringify(runLouvain(louvain, { nodes, edges, seed: 20261204 }, 'louvain-real test')), JSON.stringify(r));
  assert.equal(runLouvain(louvain, { nodes, edges: [], seed: 1 }, 'louvain-real test').modularity, 0);
});
