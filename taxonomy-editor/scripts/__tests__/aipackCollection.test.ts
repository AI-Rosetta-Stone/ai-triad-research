// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2808: every *.aipack.test.* file in the repository is collected by the AI-pack compatibility run (AI_TRIAD_AIPACK_RUN=1).
// A marked file in a directory the run's globs miss would never run there, and nothing would say so.

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import path from 'path';

const editor = path.resolve(import.meta.dirname, '../..');
const repo = path.resolve(editor, '..');
const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) =>
  execFileSync(cmd, args, { cwd, env, encoding: 'utf8' }).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
const posix = (p: string) => p.replace(/\\/g, '/');

describe('the AI-pack compatibility run (t/2808)', () => {
  it('collects every marked file', () => {
    const marked = run('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.aipack.test.ts', '*.aipack.test.tsx'], repo).sort();
    expect(marked.length).toBeGreaterThan(0);
    const vitest = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
    const listed = run(process.execPath, [vitest, 'list', '--filesOnly'], editor, { ...process.env, AI_TRIAD_AIPACK_RUN: '1' }).map(posix);
    expect(marked.filter(m => !listed.some(l => l.endsWith(m) || m.endsWith(l.replace(/^(\.\.\/)+/, ''))))).toEqual([]);
  }, 120000);
});
