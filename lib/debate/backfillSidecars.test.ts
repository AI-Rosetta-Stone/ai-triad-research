// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3069: the backfill CLIs read a debates folder. A debate's sidecar files start with `debate-` but are not debates.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { guardedFs } from '../electron-shared/__tests__/tempRootGuard.js';
import { loadTargets } from './glossaryBackfillCli.js';
import { scanFolder } from './synthesisReaderTextCli.js';

const SIDECARS = ['debate-a-diagnostics.json', 'debate-a-glossary.json', 'debate-a-comments.json', 'debate-undefined.json'];
const debate = JSON.stringify({ transcript: [{ type: 'concluding', content: 'done', metadata: { synthesis: {} } }] });

let dir: string | undefined;
afterEach(() => { if (dir) guardedFs(dir).rmSync(dir, { recursive: true, force: true }); dir = undefined; });

/** A debates folder with one debate and a sidecar of each kind, all holding the same bytes, so only the NAME can exclude one. */
function folder(): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecars-'));
  for (const name of ['debate-a.json', ...SIDECARS]) fs.writeFileSync(path.join(dir, name), debate);
  return dir;
}

describe('the backfill CLIs skip a debate\'s sidecar files (t/3069)', () => {
  it('the glossary backfill targets the debate only', () => {
    expect(loadTargets(folder()).targets.map(t => t.file)).toEqual(['debate-a.json']);
  });

  it('the synthesis reader-text scan counts the debate only', () => {
    expect(scanFolder(folder()).scanned).toBe(1);
  });
});
