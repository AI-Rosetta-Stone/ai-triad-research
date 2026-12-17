// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2373 (DevOps Lead p/233#1613, TL ruling p/7#957): the pre-push step that runs the mutant-write lint
// (operations/devops/refactorer/lint-mutant-writes.mjs --untracked, t/2363) and BLOCKS on exit 1.
// The scripts that overwrote the user-scope Pester.ps1 (t/2231, t/2355) were never committed, so the lint
// has to look at untracked files, and it has to run where they are: on the pusher's machine.
//
//   node .githooks/mutant-lint-step.mjs          exit 0 pass, exit 4 blocked (a real flag); any other code is the step itself failing: WARN and pass
//
// Exit 4 only for a real flag. Every other trouble (no lint script yet, node fine but the lint exiting 3 or
// crashing) is a visible WARN and a pass, like the other pre-push steps (a failed read is never "clean": it says so).
// Override: AITRIAD_MUTANT_LINT=skip. It is its own switch, not tied to AITRIAD_PREPUSH=skip, and says so on the push output.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A real flag exits BLOCK_EXIT, a code nothing else produces: a syntax or import crash (node exits 1) must not read as a flag (TL p/7#999).
export const BLOCK_EXIT = 4;
export const LINT_REL = 'operations/devops/refactorer/lint-mutant-writes.mjs';

/** PURE. The FLAGGED file names in the lint's stderr (`FLAGGED <path> mentions mutant ...`). */
export function flaggedFiles(stderr) {
  return [...String(stderr).matchAll(/^FLAGGED (\S+) /gm)].map((m) => m[1]);
}

/** PURE. The block message: each file, its owner, and how to clear it. */
export function blockMessage(files) {
  const lines = ['pre-push: BLOCKED a script that says "mutant", writes a file and does not use safe-mutant-write.mjs (t/2231, t/2355: two such scripts overwrote the user-scope Pester.ps1).'];
  for (const f of files) lines.push(`  ${f}\n    owner: run resolve-owner {"path": "<absolute path of ${f}>"} in the org-chart app (a lookup, not a list that drifts)`);
  lines.push(
    '  Clear each one by ONE of:',
    '    - delete it (a scratch script you no longer need; untracked files are not in git, so this is final);',
    '    - make it write and restore through withMutant() from operations/devops/refactorer/safe-mutant-write.mjs;',
    '    - add a line `lint:mutant-write-ok <reason>` to the script (a reviewed, visible exemption; the reason is required).',
    '  Then push again. See the lint for details: node operations/devops/refactorer/lint-mutant-writes.mjs --untracked',
    '  A visible override for one push: AITRIAD_MUTANT_LINT=skip git push ...  (the push output says it was used).',
  );
  return lines.join('\n');
}

/**
 * IMPURE. Run the step. io: { env, root, exists(p), run(cmd, args, cwd) -> {status, stdout, stderr, error?}, out(line), err(line) }.
 * Returns the exit code (0 pass, BLOCK_EXIT blocked).
 */
export function step(io) {
  const { env, root, exists, run, out, err } = io;
  if (env.AITRIAD_MUTANT_LINT === 'skip') {
    err('pre-push: WARN the mutant-write lint was SKIPPED by AITRIAD_MUTANT_LINT=skip. Scripts that mutate and write files were NOT checked on this push (t/2373).');
    return 0;
  }
  const lint = path.join(root, LINT_REL);
  if (!exists(lint)) {
    err(`pre-push: WARN mutant-write lint unavailable (${LINT_REL} not found; the branch predates it?); not checked.`);
    return 0;
  }
  const r = run(process.execPath, [lint, '--untracked'], root);
  if (r.error || r.status === null || r.status === undefined) {
    err(`pre-push: WARN mutant-write lint could not run (${r.error ? r.error.message : 'no exit status'}); NOT clean, not blocking.`);
    return 0;
  }
  if (r.status === 0) return 0;
  if (r.status === 1) {
    const files = flaggedFiles(r.stderr);
    if (files.length) { err(blockMessage(files)); return BLOCK_EXIT; }
    // Exit 1 with no FLAGGED line is the lint itself crashing (node exits 1 on an uncaught error): never clean, but not a flag.
    err(`pre-push: WARN mutant-write lint exited 1 with no FLAGGED line (it crashed?); NOT clean, not blocking. ${String(r.stderr).trim().slice(0, 300)}`);
    return 0;
  }
  err(`pre-push: WARN mutant-write lint exited ${r.status} (a usage or git error; a failed read is NEVER clean); not blocking this push. ${String(r.stderr).trim().slice(0, 300)}`);
  return 0;
}

/** The step's own crash is a WARN and a pass: only a real lint flag blocks (TL p/7#959). */
export function safeStep(io) {
  try {
    return step(io);
  } catch (e) {
    io.err(`pre-push: WARN the mutant-write step itself crashed (${e && e.message ? e.message : e}); NOT clean, not blocking this push.`);
    return 0;
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  process.exitCode = safeStep({
    env: process.env,
    root,
    exists: existsSync,
    run: (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60000 }),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}
