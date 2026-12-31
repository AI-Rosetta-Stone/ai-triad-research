// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3162: how tickets and changed lines are counted for the batching report (pr-budget-report.mjs). enqueue-pr once made a small one-ticket
// train wait 2 hours on these counts; PI D-365 removed that wait (t/3946). Still on the gate list (gate-file-change.mjs).

import { isGeneratedPath, readBody, ticketTableFacts } from './landing-vehicle.mjs';

export const SMALL_LINES = 400;                  // under this many changed lines is small; exactly 400 is not

// t/3319 (TL ruling t/3319#2): a top-level bullet counts only when it STARTS with a ticket ref (`- **t/3314:**`), including a run joined
// there (`- **t/3196 + t/3303:**`). A ref later in the bullet, in prose or in a nested bullet does not count. Tables and bullets are read
// only from the VISIBLE body: a sample inside a code block or a comment counts for nothing.
/** PURE. The tickets a PR carries: its visible ticket table; without one, those its title, branch name and leading bullets name. */
export function ticketsOf(pr) {
  const table = ticketTableFacts(pr.body).tickets;
  if (table.length) return table;
  const refs = new Set(readBody(pr.body).bulletRefs);
  for (const s of [pr.title, String(pr.headRefName ?? '').replace(/^(?:feat|fix|incident|devops|docs|ci)\/t(\d+)/, 't/$1')]) {
    for (const m of String(s ?? '').matchAll(/\bt\/(\d+)\b/g)) refs.add(`t/${m[1]}`);
  }
  return [...refs].sort();
}

/**
 * PURE. A PR's changed lines (additions + deletions) without generated files and lockfiles, or null when they cannot be told: no file list,
 * a count that is not an integer, or more files than were read whose read part is still under SMALL_LINES.
 */
export function changedLines(pr) {
  if (!Array.isArray(pr.files)) return null;
  let total = 0;
  for (const f of pr.files) {
    if (!Number.isInteger(f?.additions) || !Number.isInteger(f?.deletions)) return null;
    if (!isGeneratedPath(f.path)) total += f.additions + f.deletions;
  }
  const cut = !Number.isInteger(pr.changedFiles) || pr.changedFiles > pr.files.length;
  return cut && total < SMALL_LINES ? null : total;
}
