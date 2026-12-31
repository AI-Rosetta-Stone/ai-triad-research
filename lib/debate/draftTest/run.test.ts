// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: the command stops on its arguments, before it reads any AI data

// @vitest-environment node
// t/3870: the draft test command asks which models may run it. Both runs stop on an argument check, so neither can send a call.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-run-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** What the command says about an unmarked model. `--rounds 1.5` is refused right after the model check. */
function refusal(...extra: string[]): string {
  const draft = path.join(dir, 'draft.txt');
  fs.writeFileSync(draft, 'Fines apply.');
  const args = ['--draft', draft, '--ids', 'P1', '--match', 'part', '--out', dir, '--model', 'no-such-model', '--rounds', '1.5', ...extra];
  // cwd = lib, so that `tsx` resolves from lib/node_modules.
  return spawnSync(process.execPath, ['--import', 'tsx', path.join(HERE, 'run.ts'), ...args], { cwd: path.resolve(HERE, '../..'), encoding: 'utf8', timeout: 120_000 }).stderr;
}

describe('the draft test command', () => {
  it('refuses a model that is not marked for Test my draft', () => {
    expect(refusal()).toContain('no-such-model is not marked for Test my draft');
  }, 130_000);

  it('runs it with --any-model', () => {
    const said = refusal('--any-model');
    expect(said).toContain('--rounds must be a whole number');
    expect(said).not.toContain('not marked');
  }, 130_000);
});
