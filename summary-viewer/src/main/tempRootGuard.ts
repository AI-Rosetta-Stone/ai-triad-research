// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2240 (incident t/2238): a test that points AI_TRIAD_DATA_ROOT at a temp folder and then lets the APP write (or writes itself)
// under the app resolver's paths must prove first that the resolver really landed in that folder. Otherwise a resolver bug sends
// the writes and deletes into the real data checkout. Test support only; never imported by the app.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActionableError } from '../../../lib/debate/errors';

function realOfDeepestAncestor(p: string): string {
  let cur = path.resolve(p);
  const tail: string[] = [];
  while (!fs.existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) break;
    tail.unshift(path.basename(cur));
    cur = up;
  }
  // A filesystem root that does not exist (a missing drive) has nothing to resolve; keep it as written so it is refused, not thrown at.
  return path.join(fs.existsSync(cur) ? fs.realpathSync(cur) : cur, ...tail);
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Throws unless `target` is inside `root` and `root` is inside the OS temp dir (links resolved). Call before any write or delete. */
export function assertUnderTempRoot(target: string, root: string): void {
  const realRoot = realOfDeepestAncestor(root);
  const realTarget = realOfDeepestAncestor(target);
  const tmp = fs.realpathSync(os.tmpdir());
  if (inside(realRoot, tmp) && realRoot !== tmp && inside(realTarget, realRoot)) return;
  throw new ActionableError({
    goal: 'Keep a test from writing or deleting outside its own temp folder',
    problem: `"${target}" is not inside the test's temp root "${root}" (or that root is not inside ${os.tmpdir()})`,
    location: 'summary-viewer/src/main/tempRootGuard.ts assertUnderTempRoot',
    nextSteps: [
      'Check that AI_TRIAD_DATA_ROOT is set to the temp root before fileIO is imported, and that the resolver honours it.',
      'Never point a test at a real data checkout (incident t/2238).',
    ],
    code: 'test_write_outside_temp_root',
  });
}

/** The write and delete calls a test uses, each refused before touching the disk unless its target is under `root`. */
export function guardedFs(root: string) {
  return {
    writeFileSync: (p: string, data: string, enc: BufferEncoding = 'utf8'): void => { assertUnderTempRoot(p, root); fs.writeFileSync(p, data, enc); },
    mkdirSync: (p: string, opts?: fs.MakeDirectoryOptions): void => { assertUnderTempRoot(p, root); fs.mkdirSync(p, opts); },
    rmSync: (p: string, opts?: fs.RmOptions): void => { assertUnderTempRoot(p, root); fs.rmSync(p, opts); },
  };
}
