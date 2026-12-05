// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1206 (option c, TL t/1206#6): which consult-hold-guard runs to re-run when the consult-hold label is removed.
// A pull_request_review-event run that failed while the label was on is a separate check run that keeps the required
// context red after the label is gone. consult-hold-rerun.yml re-runs exactly those failed runs, for the PR's current head.
//
// The workflow step has no checkout, so it carries a verbatim copy of selectRerunRuns between the BEGIN/END markers;
// consult-hold-rerun.test.mjs fails if the two copies differ.

// BEGIN select-reruns
function selectRerunRuns(runs, headSha) {
  const out = [];
  for (const r of (Array.isArray(runs) ? runs : []).slice(0, 30)) {
    if (!r || r.event !== 'pull_request_review') continue;
    if (r.head_sha !== headSha) continue;
    if (r.status !== 'completed' || r.conclusion !== 'failure') continue;
    out.push(r.id);
  }
  return out;
}
// END select-reruns

// t/1206#9: the sweep after a passing review-event run. Same bound, but BOTH guard events count, and a failed run of either is stale.
// BEGIN select-sweep
function selectSweepRuns(runs, headSha) {
  const out = [];
  for (const r of (Array.isArray(runs) ? runs : []).slice(0, 30)) {
    if (!r || (r.event !== 'pull_request_review' && r.event !== 'pull_request')) continue;
    if (r.head_sha !== headSha) continue;
    if (r.status !== 'completed' || r.conclusion !== 'failure') continue;
    out.push(r.id);
  }
  return out;
}
// END select-sweep

export { selectRerunRuns, selectSweepRuns };
