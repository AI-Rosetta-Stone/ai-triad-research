// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2029: the one shared way for the scripts here to run the GitHub CLI, so a fix such as t/2024's reply limit is made once.
//
// - Returns stdout as text. An error is Node's own, unchanged: the caller decides what it means.
// - No retry and no time limit by default: pass `timeout`, or retry in the caller, where it is known to be safe.
// - By default gh's stderr also reaches the console (Node's default); pass `stdio: ['ignore', 'pipe', 'pipe']` to only capture it.
//
// No gate script loads this file. One that does makes it a gate file (gate-file-change.mjs), and every later edit then needs a gate review.

import { execFileSync } from 'node:child_process';

/** 64 MiB. Node's own default is 1 MiB, which a large PR's changed files exceed (t/2024: 3.7 MB for #6770). */
export const GH_MAX_BUFFER = 64 * 1024 * 1024;

/** Runs `gh` with `args`. `options` are execFileSync's and win over the defaults; `exec` is for tests. */
export function gh(args, options = {}, exec = execFileSync) {
  return exec('gh', args, { encoding: 'utf8', maxBuffer: GH_MAX_BUFFER, ...options });
}
