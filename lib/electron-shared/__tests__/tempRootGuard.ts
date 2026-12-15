// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2240 (incident t/2238): a fixture test that sets AI_TRIAD_DATA_ROOT to a temp root and then writes or deletes at a path the APP's
// resolver returned (getActiveTaxonomyDirPath(), resolveDataPath(), ...) trusts the resolver to honour the variable. When it does not
// (a resolver bug, a cache across files, the worktree fallback) the test writes to and deletes from the real data checkout.
//
// guardedFs(root) returns the mutating fs calls a fixture needs, each of which first checks that its target is inside `root` and that
// `root` is itself inside the OS temp directory. The check runs BEFORE any fs call, resolves symlinks and junctions with realpath on
// the deepest existing ancestor (so a link that points out of the root is refused), and throws an ActionableError.
//
// Use it for every write and delete in a test that sets AI_TRIAD_DATA_ROOT or otherwise reaches for the app's own paths:
//   const tfs = guardedFs(H.root);   tfs.writeFileSync(path.join(dir, 'x.json'), '{}');   tfs.rmSync(dir, { recursive: true, force: true });
// Reads (readFileSync, existsSync, readdirSync) need no guard. The guard test tempRootGuard.guard.test.ts keeps the number of tests that
// still call fs directly from growing.
// t/2251: the one copy, shared by the taxonomy-editor, summary-viewer and workflow-app tests. Test support only; never imported by an app.

import fs from 'fs';
import os from 'os';
import path from 'path';

import { ActionableError } from '../../debate/errors.js';

/** The real path of `p`, which need not exist: the deepest existing ancestor is resolved with realpath, the rest is appended as is. */
function realish(p: string): string {
  const abs = path.resolve(p);
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return path.join(real, ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs; // nothing on the path exists (an unmounted drive); compare lexically
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);

/** True when `child` is `parent` or inside it. Both must already be real paths. */
function isInside(child: string, parent: string): boolean {
  const rel = path.relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Throws, before any fs call, unless `target` is inside `tempRoot` and `tempRoot` is inside the OS temp directory. */
export function assertUnderTempRoot(target: string, tempRoot: string): void {
  const root = realish(tempRoot);
  const tmp = realish(os.tmpdir());
  if (!isInside(root, tmp) || norm(root) === norm(tmp)) {
    throw new ActionableError({
      goal: 'Guard a test fixture write',
      problem: `the test's temp root "${tempRoot}" is not a folder inside the OS temp directory "${os.tmpdir()}"`,
      location: 'lib/electron-shared/__tests__/tempRootGuard.ts → assertUnderTempRoot',
      nextSteps: ['Create the temp root under os.tmpdir() (or TEMP/TMPDIR) with a unique name', 'Never point a fixture root at a data checkout'],
      code: 'test_write_outside_temp_root',
    });
  }
  const real = realish(target);
  if (!isInside(real, root)) {
    throw new ActionableError({
      goal: 'Guard a test fixture write',
      problem: `refused to touch "${target}" (resolves to "${real}"): it is outside the test's temp root "${root}"`,
      location: 'lib/electron-shared/__tests__/tempRootGuard.ts → assertUnderTempRoot',
      nextSteps: [
        'The app resolver returned a path outside the temp root: check that AI_TRIAD_DATA_ROOT is honoured before the module under test loads',
        'Nothing was written or deleted',
      ],
      code: 'test_write_outside_temp_root',
    });
  }
}

export interface GuardedFs {
  writeFileSync(file: string, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions): void;
  appendFileSync(file: string, data: string | Uint8Array, options?: fs.WriteFileOptions): void;
  mkdirSync(dir: string, options?: fs.MakeDirectoryOptions & { recursive?: boolean }): void;
  rmSync(target: string, options?: fs.RmOptions): void;
  unlinkSync(target: string): void;
  rmdirSync(target: string): void;
  copyFileSync(src: string, dest: string): void;
  renameSync(from: string, to: string): void;
}

/** The mutating fs calls, each refusing a target outside `tempRoot` before it touches the disk. */
export function guardedFs(tempRoot: string): GuardedFs {
  const ok = (...targets: string[]): void => { for (const t of targets) assertUnderTempRoot(t, tempRoot); };
  return {
    writeFileSync: (file, data, options) => { ok(file); fs.writeFileSync(file, data, options); },
    appendFileSync: (file, data, options) => { ok(file); fs.appendFileSync(file, data, options); },
    mkdirSync: (dir, options) => { ok(dir); fs.mkdirSync(dir, options); },
    rmSync: (target, options) => { ok(target); fs.rmSync(target, options); },
    unlinkSync: (target) => { ok(target); fs.unlinkSync(target); },
    rmdirSync: (target) => { ok(target); fs.rmdirSync(target); },
    copyFileSync: (src, dest) => { ok(dest); fs.copyFileSync(src, dest); },
    renameSync: (from, to) => { ok(from, to); fs.renameSync(from, to); },
  };
}
