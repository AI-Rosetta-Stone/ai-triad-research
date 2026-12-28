// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3544. Run: node --test operations/devops/worktree-links.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { planLinks, removeLink } from './worktree-links.mjs';

const root = path.resolve('wt');
const link = (rel, target) => ({ path: path.join(root, rel), target });
const inPkg = path.join(root, 'node_modules', '.pnpm', 'pkg');
const away = path.resolve('elsewhere');

test('every link at or under a node_modules is removed, wherever it points; others are left to git', () => {
  const links = [link('node_modules', away), link('lib/node_modules', inPkg), link('node_modules/a', inPkg), link('node_modules/d', away), link('lib/x/node_modules/y/b', inPkg), link('docs/c', inPkg), link('node_modules_old/e', away)];
  const r = planLinks(root, links, () => false);
  assert.deepEqual(r.remove, links.slice(0, 5).map((l) => l.path));
  assert.deepEqual(r.blocked, []);
});

test('a Linux link that is not cleared blocks the removal, wherever it is and wherever it points', () => {
  const cleared = [link('node_modules', away), link('lib/node_modules', away), link('node_modules/p', away)];
  const stuck = [link('dist/x', away), link('dist/y', inPkg), link('z', inPkg)];
  const r = planLinks(root, [...cleared, ...stuck], () => true);
  assert.deepEqual(r.remove, cleared.map((l) => l.path));
  assert.deepEqual(r.blocked, stuck);
});

test('removeLink: unlink only when the entry is not a directory; any other rmdir error is thrown', () => {
  const calls = [];
  const fsWith = (code) => ({ rmdirSync: () => { throw Object.assign(new Error(code), { code }); }, unlinkSync: (p) => calls.push(p) });
  removeLink('f', fsWith('ENOTDIR'));
  assert.deepEqual(calls, ['f']);
  assert.throws(() => removeLink('g', fsWith('ENOTEMPTY')), /ENOTEMPTY/);
  assert.deepEqual(calls, ['f']);
});
