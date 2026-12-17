// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2373 (DevOps Lead p/233#1613, TL ruling p/7#957): the pre-push step that runs the mutant-write lint
// (operations/devops/refactorer/lint-mutant-writes.mjs --untracked, t/2363) and BLOCKS on exit 1.
// The scripts that overwrote the user-scope Pester.ps1 (t/2231, t/2355) were never committed, so the lint
// has to look at untracked files, and it has to run where they are: on the pusher's machine.
//
//   node .githooks/mutant-lint-step.mjs          exit 0 pass, exit 1 blocked
//
// Exit 1 only for a real flag. Every other trouble (no lint script yet, node fine but the lint exiting 3 or
// crashing) is a visible WARN and a pass, like the other pre-push steps (a failed read is never "clean": it says so).
// Override: AITRIAD_MUTANT_LINT=skip. It is its own switch, not tied to AITRIAD_PREPUSH=skip, and says so on the push output.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LINT_REL = 'operations/devops/refactorer/lint-mutant-writes.mjs';

/** Owner by path prefix, first match wins. A role is named so a pusher can ask the right collaborator. */
export const OWNERS = Object.freeze([
  ['refactorer-complex/', 'RefactorerComplex (74fecdc3-2583-4d60-8a58-1fa7c5599cd7)'],
  ['refactorer/', 'Refactorer (c6d57a8d-7f49-4f1a-a53f-6685e12ebee0)'],
  ['operations/devops/refactorer/', 'DevOps Lead (cad2074a-520d-414b-a665-d505a9d24de5)'],
  ['operations/devops/worker/', 'DevOps Worker (d6bbb177-724b-466d-8382-67dd16bb3bb9)'],
  ['operations/devops/', 'DevOps Lead (cad2074a-520d-414b-a665-d505a9d24de5)'],
  ['scripts/', 'PowerShell (73fad27e-2c27-4559-be5e-8f2757bd4c58)'],
  ['lib/debate/', 'Debate Engine (0529ba14-3572-4349-b481-faaa3c8eba2d)'],
  ['taxonomy-editor/', 'Rosetta Stone (7261987e-c2fa-4526-9cc3-066b136bc9df)'],
  ['engineering/tech-lead/', 'Tech Lead (ad4e628f-977f-474e-ae78-f0600f1b1066)'],
]);

/** PURE. The owner line for a repo-relative path. */
export function ownerOf(file) {
  const f = String(file).replace(/\\/g, '/');
  const hit = OWNERS.find(([p]) => f.startsWith(p));
  return hit ? hit[1] : 'unknown: run `resolve-owner {"path": "<absolute path>"}` in the org-chart app';
}

/** PURE. The FLAGGED file names in the lint's stderr (`FLAGGED <path> mentions mutant ...`). */
export function flaggedFiles(stderr) {
  return [...String(stderr).matchAll(/^FLAGGED (\S+) /gm)].map((m) => m[1]);
}

/** PURE. The block message: each file, its owner, and how to clear it. */
export function blockMessage(files) {
  const lines = ['pre-push: BLOCKED a script that says "mutant", writes a file and does not use safe-mutant-write.mjs (t/2231, t/2355: two such scripts overwrote the user-scope Pester.ps1).'];
  for (const f of files) lines.push(`  ${f}\n    owner: ${ownerOf(f)}`);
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
 * Returns the exit code (0 pass, 1 blocked).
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
    if (files.length) { err(blockMessage(files)); return 1; }
    // Exit 1 with no parseable FLAGGED line: still a block, with the raw output so the pusher can act.
    err(`pre-push: BLOCKED by the mutant-write lint (exit 1); its output:\n${String(r.stderr).trim()}\n  Override for one push: AITRIAD_MUTANT_LINT=skip git push ...`);
    return 1;
  }
  err(`pre-push: WARN mutant-write lint exited ${r.status} (a usage or git error; a failed read is NEVER clean); not blocking this push. ${String(r.stderr).trim().slice(0, 300)}`);
  return 0;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  process.exitCode = step({
    env: process.env,
    root,
    exists: existsSync,
    run: (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60000 }),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}
