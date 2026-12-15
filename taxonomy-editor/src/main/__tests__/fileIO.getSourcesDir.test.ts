// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1550: the real fileIO getSourcesDir honours AI_TRIAD_SOURCES_ROOT first, so a capture's scratch
// sources are read instead of the sources_root in .aitriad.json. Same electron-mock / data-root hoist as
// fileIO.getNodeSources.test.ts.

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const hoisted = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/t1550-get-sources-dir-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { root };
});
const tfs = guardedFs(hoisted.root); // t/2240: every fixture write and delete is refused outside this test's temp root

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));

import { getSourcesDir } from '../fileIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const priorEnv = process.env.AI_TRIAD_SOURCES_ROOT;

afterEach(() => {
  if (priorEnv === undefined) delete process.env.AI_TRIAD_SOURCES_ROOT;
  else process.env.AI_TRIAD_SOURCES_ROOT = priorEnv;
  tfs.rmSync(hoisted.root, { recursive: true, force: true });
});

describe('getSourcesDir (t/1550)', () => {
  it('returns the AI_TRIAD_SOURCES_ROOT directory when it exists, whatever .aitriad.json says', () => {
    const scratch = path.join(hoisted.root, 'scratch-sources');
    tfs.mkdirSync(scratch, { recursive: true });
    process.env.AI_TRIAD_SOURCES_ROOT = scratch;
    expect(getSourcesDir()).toBe(scratch);
  });

  it('does not return the env directory once it is gone', () => {
    process.env.AI_TRIAD_SOURCES_ROOT = path.join(hoisted.root, 'missing');
    expect(getSourcesDir()).not.toBe(process.env.AI_TRIAD_SOURCES_ROOT);
  });
});
