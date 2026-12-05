// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1145: pre-squash history source for git-cochange. A squash merge hides the PR's own commits (their ticket ids, author dates, per-ticket
// file sets). When the PR's head is available locally under a ref namespace (default refs/pr/<N>, fetched by `fetchPrRefs`), this module
// replaces the squash commit by the PR's own commits. General tool: the subject pattern that yields the PR number and the head-ref rule are
// config; nothing here knows a repository. Only `fetchPrRefs` touches the network; everything else is local git or pure.

import { execFileSync } from 'node:child_process';
import { actionableError, git, stderrWarn } from './index.mjs';

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * PURE. Commits whose subject yields a PR number: [{ prNumber, squashSha }] sorted by prNumber. `prRegex` has one capture group for the number
 * (for example /\(#(\d+)\)\s*$/). A number seen on two commits keeps the newest (last in `commits`' order is not assumed: the later date wins).
 */
export function squashCandidates(commits, prRegex) {
  const re = prRegex instanceof RegExp ? new RegExp(prRegex.source, prRegex.flags.replace('g', '')) : new RegExp(String(prRegex));
  const by = new Map();
  for (const c of commits) {
    const m = re.exec(c.subject);
    if (!m) continue;
    const n = Number(m[1]);
    const prev = by.get(n);
    if (!prev || c.ms > prev.ms) by.set(n, { prNumber: n, squashSha: c.sha, ms: c.ms });
  }
  return [...by.values()].map(({ prNumber, squashSha }) => ({ prNumber, squashSha })).sort((a, b) => a.prNumber - b.prNumber);
}

/**
 * PURE. The candidates whose PR is in `headRefs` (Map or object: prNumber -> head branch name; only merged PRs belong in it) and whose head
 * branch matches `headRefRegex` (for example /^train\//).
 */
export function selectByHeadRef(candidates, headRefs, headRefRegex) {
  const re = headRefRegex instanceof RegExp ? new RegExp(headRefRegex.source, headRefRegex.flags.replace('g', '')) : new RegExp(String(headRefRegex));
  const get = (n) => (headRefs instanceof Map ? headRefs.get(n) : headRefs[n]);
  return candidates.filter((c) => { const h = get(c.prNumber); return typeof h === 'string' && re.test(h); });
}

/**
 * Fetches the PR heads into the ref namespace: `git fetch <remote> <refspec>` (for example '+refs/pull/*\/head:refs/pr/*'). Impure: network.
 * Never called by the pure functions. A failure is an ActionableError (the caller may downgrade it to a WARN and use the refs already local).
 */
export function fetchPrRefs(repo, { remote = 'origin', refspec } = {}) {
  if (!refspec) throw actionableError({ goal: 'Fetch PR heads', problem: 'no refspec was given', location: 'fetchPrRefs', nextSteps: ["Pass refspec, for example '+refs/pull/*/head:refs/pr/*'"] });
  git(repo, ['fetch', '--quiet', remote, refspec]);
}

const FORMAT = '%x1e%H%x1f%aI%x1f%an%x1f%ae%x1f%s%x1f%b%x1d';

/** Parses `git log --name-only --format=FORMAT` text into commits (the same shape loadCommits returns). */
function parseLog(out) {
  const commits = [];
  for (const rec of out.split('\x1e')) {
    if (!rec.trim()) continue;
    const [head, tail = ''] = rec.split('\x1d');
    const [sha, date, author, email, subject, body = ''] = head.split('\x1f');
    commits.push({ sha: sha.trim(), date, ms: Date.parse(date), author, email, subject, body, files: [...new Set(tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))].sort(cmp) });
  }
  return commits;
}

/** sha -> stable patch-id for these commits (one `git log -p | git patch-id --stable`). Commits with an empty patch have no entry. */
export function patchIds(repo, shas, { chunk = 40 } = {}) {
  // t/1135: in chunks, because the diff text of thousands of commits at once exceeds the 512 MB string limit on a long window (the ids are per commit, so chunking changes nothing).
  const out = new Map();
  for (let i = 0; i < shas.length; i += chunk) {
    const part = shas.slice(i, i + chunk);
    const patches = execFileSync('git', ['-c', 'core.quotepath=off', 'log', '--no-walk=unsorted', '--stdin', '--no-merges', '--no-renames', '-p', '--format=commit %H'], { cwd: repo, input: `${part.join('\n')}\n`, maxBuffer: 1 << 30 });
    const ids = execFileSync('git', ['patch-id', '--stable'], { cwd: repo, input: patches, encoding: 'utf8', maxBuffer: 1 << 28 });
    for (const line of ids.split(/\r?\n/)) { const [pid, sha] = line.trim().split(/\s+/); if (pid && sha) out.set(sha, pid); }
  }
  return out;
}

/**
 * Replaces the squash commit of each PR in `prs` with the PR's own commits.
 *   commits: loadCommits output (the squash commits are in it).
 *   prs: [{ prNumber, squashSha }] (already narrowed to the PRs that should be replaced).
 *   opts: { namespace ('refs/pr'), since, until (same trimming as loadCommits, by author date), warn }.
 * The PR's own commits are `git log refs/pr/N --not <squash>^` (no merges, no renames): the first parent of the squash is the base on main.
 * Dates are AUTHOR dates (a rebase rewrites committer dates). Dedupe, in this order of precedence: a commit already in `commits` (same sha,
 * for example a merge-commit PR whose commits are on main) or patch-identical (stable patch-id) to a commit already counted (main's own
 * commits first, then earlier PRs, oldest PR number first) is not counted twice. A PR whose ref is missing (or whose squash has no parent)
 * keeps its squash commit and logs one WARN naming the PR.
 * Returns { commits (sorted by date then sha), summary: { prs, replaced, recovered, duplicates, missingRef, warnings, replacedPrs, missingPrs } }.
 */
export function backfillPreSquash(repo, commits, prs, { namespace = 'refs/pr', since, until, warn = stderrWarn } = {}) {
  const sinceMs = since ? Date.parse(since) : null; const untilMs = until ? Date.parse(until) : null;
  const inRange = (c) => !(sinceMs !== null && c.ms < sinceMs) && !(untilMs !== null && c.ms > untilMs);
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const plan = [];
  let warnings = 0; const missingPrs = [];
  for (const pr of [...prs].sort((a, b) => a.prNumber - b.prNumber)) {
    const ref = `${namespace}/${pr.prNumber}`;
    const squash = bySha.get(pr.squashSha);
    if (!squash) continue;
    const head = git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFail: true });
    const base = git(repo, ['rev-parse', '--verify', '--quiet', `${pr.squashSha}^`], { allowFail: true });
    if (head === null || base === null) {
      warn(`PR #${pr.prNumber}: ${head === null ? `ref ${ref} is missing` : `squash ${pr.squashSha.slice(0, 10)} has no parent`}; the squash commit ${pr.squashSha.slice(0, 10)} is kept (no per-commit history)`);
      warnings++; missingPrs.push(pr.prNumber);
      continue;
    }
    const own = parseLog(git(repo, ['log', '--no-merges', '--no-renames', '--name-only', `--format=${FORMAT}`, head.trim(), '--not', base.trim()]));
    plan.push({ pr, squash, own });
  }
  const replacedShas = new Set(plan.map((p) => p.squash.sha));
  const patch = patchIds(repo, [...commits.filter((c) => !replacedShas.has(c.sha)).map((c) => c.sha), ...plan.flatMap((p) => p.own.map((c) => c.sha))]);
  const seenPatch = new Set();
  for (const c of commits) if (!replacedShas.has(c.sha) && patch.has(c.sha)) seenPatch.add(patch.get(c.sha));
  const out = commits.filter((c) => !replacedShas.has(c.sha));
  const counted = new Set(out.map((c) => c.sha));
  let recovered = 0; let duplicates = 0;
  for (const { pr, own } of plan) {
    for (const c of own.sort((a, b) => a.ms - b.ms || cmp(a.sha, b.sha))) {
      if (counted.has(c.sha)) { duplicates++; continue; }
      const pid = patch.get(c.sha);
      if (pid && seenPatch.has(pid)) { duplicates++; continue; }
      counted.add(c.sha); if (pid) seenPatch.add(pid);
      if (!inRange(c)) continue;
      out.push({ ...c, viaPr: pr.prNumber });
      recovered++;
    }
  }
  out.sort((a, b) => a.ms - b.ms || cmp(a.sha, b.sha));
  return {
    commits: out,
    summary: {
      prs: prs.length, replaced: plan.length, recovered, duplicates, missingRef: missingPrs.length, warnings,
      replacedPrs: plan.map((p) => p.pr.prNumber), missingPrs,
    },
  };
}
