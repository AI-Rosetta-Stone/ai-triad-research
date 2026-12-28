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

test('only links under node_modules that point inside the worktree are removed', () => {
  const links = [link('node_modules/a', inPkg), link('lib/x/node_modules/b', inPkg), link('docs/c', inPkg), link('node_modules/d', away), link('node_modules/e', root + '-other')];
  const r = planLinks(root, links, () => false);
  assert.deepEqual(r.remove, [links[0].path, links[1].path]);
  assert.deepEqual(r.blocked, []);
});

test('a Linux link that points outside the worktree blocks the removal', () => {
  const links = [link('node_modules/a', inPkg), link('node_modules/d', away)];
  assert.deepEqual(planLinks(root, links, () => true).blocked, [links[1]]);
});

test('removeLink: unlink only when the entry is not a directory; any other rmdir error is thrown', () => {
  const calls = [];
  const fsWith = (code) => ({ rmdirSync: () => { throw Object.assign(new Error(code), { code }); }, unlinkSync: (p) => calls.push(p) });
  removeLink('f', fsWith('ENOTDIR'));
  assert.deepEqual(calls, ['f']);
  assert.throws(() => removeLink('g', fsWith('ENOTEMPTY')), /ENOTEMPTY/);
  assert.deepEqual(calls, ['f']);
});
