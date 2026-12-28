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

// t/2921: the payload-independent repair (consult-hold-rerun.yml's t/2921 step). The hold label is removed by tier-check with
// the workflow GITHUB_TOKEN, and GitHub creates no workflow run for a GITHUB_TOKEN-made event, so the repair must resolve the
// PR from repo state, not the event payload (a tier-check relay/comment run carries main's sha and no PR, t/2921#12). Failed
// consult-hold-guard runs index the heads; an open PR targeting main WITHOUT the consult-hold label names the PR; a failed guard
// run of such a head with run_attempt <= maxAttempt is stale and is re-run, at most maxRerunsPerHead per head per scan
// (t/2921#30.7), so one busy head cannot spend the whole scan budget. Heads whose every failed run is exhausted are reported so
// a human can look — and a failed guard run on an unheld head can also be a LEGITIMATE red (a T2 PR awaiting Second Opinion
// clearance fails closed until the clearance lands), so the exhausted report is informational, not an error (SO t/2921#32).
// Bounded; the guard's fail-closed semantics are untouched.
// t/3067 (DevOps Lead t/2921#43): the dedup state (seen run ids + the per-head cap) is scan-wide when the caller
// supplies it, so two open PRs on one head cannot each spend the cap or re-POST a run after an unknown outcome.
// BEGIN select-stale-hold
function selectStaleHoldRuns(failedRuns, openPRs, maxAttempt, maxRerunsPerHead = 5, dedup = null) {
  const byHead = new Map();
  for (const r of (Array.isArray(failedRuns) ? failedRuns : []).slice(0, 30)) {
    if (!r || r.status !== 'completed' || r.conclusion !== 'failure') continue;
    const sha = r.head_sha || '';
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    if (!byHead.has(sha)) byHead.set(sha, []);
    byHead.get(sha).push(r);
  }
  const rerun = [];
  // t/3067 (DevOps Lead t/2921#43): the dedup state is SCAN-WIDE when the caller passes it in — two open PRs on one
  // head must not each spend the per-head cap, and a run id already selected is never selected again after an unknown
  // outcome. It is recorded here, before the caller sends. Without caller-supplied state the function keeps its own,
  // so a single-PR call behaves exactly as before.
  const seen = (dedup && dedup.seen) || new Set();
  const exhausted = new Set();
  const takenByHead = (dedup && dedup.takenByHead) || new Map();
  for (const pr of (Array.isArray(openPRs) ? openPRs : [])) {
    if (!pr || ((pr.base || {}).ref) !== 'main') continue;
    const labels = Array.isArray(pr.labels) ? pr.labels : [];
    if (labels.some((l) => (l || {}).name === 'consult-hold')) continue;
    const sha = ((pr.head || {}).sha) || '';
    const runs = byHead.get(sha) || [];
    if (runs.length === 0) continue;
    let stale = 0;
    let taken = takenByHead.get(sha) || 0;
    for (const r of runs) {
      if ((r.run_attempt || 1) > maxAttempt) continue;
      // t/3067: stale counts attempt-eligible runs whether or not dedup has seen them — an exhausted head is a
      // run_attempt fact, not an artifact of this scan's dedup state.
      stale += 1;
      if (taken < maxRerunsPerHead && !seen.has(r.id)) { rerun.push(r.id); seen.add(r.id); taken += 1; }
    }
    takenByHead.set(sha, taken);
    if (stale === 0) exhausted.add(sha);
  }
  return { rerun, exhausted: [...exhausted].sort() };
}
// END select-stale-hold

// t/2632: the opposite repair. tier-check ADDS the hold with the workflow GITHUB_TOKEN, which starts no guard run, so a
// guard that passed before the add stays green. A successful guard run on a head whose PR carries the label is therefore
// stale by construction (with the label on, the guard fails), and is re-run in full. It cannot loop: the re-run fails.
// BEGIN select-held-green
function selectHeldGreenRuns(runs, headSha, maxAttempt = 5) {
  const rerun = [];
  const exhausted = [];
  for (const r of (Array.isArray(runs) ? runs : []).slice(0, 30)) {
    if (!r || (r.event !== 'pull_request_review' && r.event !== 'pull_request')) continue;
    if (r.head_sha !== headSha) continue;
    if (r.status !== 'completed' || r.conclusion !== 'success') continue;
    ((r.run_attempt || 1) > maxAttempt ? exhausted : rerun).push(r.id);
  }
  return { rerun, exhausted };
}
// END select-held-green

export { selectRerunRuns, selectSweepRuns, selectStaleHoldRuns, selectHeldGreenRuns };
