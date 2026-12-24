// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/718 step 1 (report-only): the daily worktree sweep's remote-branch pass. GitHub offers 'Compare & pull request' for any
// branch pushed recently by the signed-in user that has no open PR, and every agent pushes as the PI's login, so the main
// page shows a row of banners that look like PRs waiting for a click. This pass lists every origin branch with no open PR
// and says, for each, whether ALL its commits are already on origin/main. It NEVER deletes anything and raises no WARN
// (the wrapper pings WARN lines; this pass is a log and a summary until the TL has read the first report).
//
// Per branch (after `git fetch --prune origin`):
//   ancestor           the tip is an ancestor of origin/main
//   patch-equivalent   `git cherry origin/main <tip>` shows no `+` line (the squash-merge and cherry-pick case)
//   unmerged: N        N commits have no equivalent on origin/main
// Never considered, whatever their state: main, backup/*, tags/*, incident/*, gh-readonly-queue/*, and any branch with an open
// PR (an open PR includes a queued one). They are counted as 'protected', never listed as deletable.
// Fail closed: if the fetch, the branch list or the open-PR list cannot be read, the pass says 'could not evaluate' and lists
// NO branch as merged.
//
// t/718 step 2 (TL decision, t/718#9): the pass also names DELETE CANDIDATES, and deletes them only when asked (`deleteMerged`, the CLI's
// --delete-remote-merged). A branch is a candidate only if ALL hold: (1) every commit is on origin/main (ancestor, or git cherry shows
// only '-'); (2) no open PR has it as head (a queued PR is open); (3) its tip commit is older than 7 days; (4) its name is not main,
// train/*, incident/*, release/*, gh-readonly-queue/* or dependabot/*. backup/* and tags/* stay protected too (the original t/718
// rule, stricter than #9's list). The deletion pushes `--force-with-lease=refs/heads/<name>:<sha>`, so it only deletes if the remote
// tip is still the SHA that was judged, re-reads the open PRs just before the first delete, logs name + FULL sha + the restore command
// per branch (`git push origin <sha>:refs/heads/<name>`), and stops (deleting nothing more) if the fresh PR read fails. A failed delete
// is a WARN line; the rest continue.

import { execFileSync, spawn } from 'node:child_process';

export const PROTECTED_PREFIXES = Object.freeze(['backup/', 'tags/', 'incident/', 'gh-readonly-queue/']);
export const PROTECTED_EXACT = Object.freeze(['main']);
/** t/718#9: never deleted even when merged and idle. (PROTECTED_PREFIXES above are never even considered.) */
export const DELETE_EXCLUDED_PREFIXES = Object.freeze(['train/', 'incident/', 'release/', 'gh-readonly-queue/', 'dependabot/']);
export const DELETE_MIN_AGE_DAYS = 7;

/**
 * PURE. The delete candidates among already-judged branches. `judged`: [{ name, sha, date, state }] for the UNPROTECTED branches with no open
 * PR; `state` is mergeState's. Returns [{ name, sha, date, state }] sorted by name. A date that does not parse is not old: not a candidate.
 */
export function deletionCandidates(judged, { now = new Date(), minAgeDays = DELETE_MIN_AGE_DAYS } = {}) {
  const cutoff = now.getTime() - minAgeDays * 24 * 3600 * 1000;
  return judged
    .filter((b) => (b.state === 'ancestor' || b.state === 'patch-equivalent')
      && !DELETE_EXCLUDED_PREFIXES.some((p) => b.name.startsWith(p))
      && /^[0-9a-f]{40}$/.test(b.sha)
      && Number.isFinite(Date.parse(b.date)) && Date.parse(b.date) <= cutoff)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** PURE. Why a branch is never considered, or null. `open` is the set of branch names with an open PR from this repository. */
export function protectedReason(name, open) {
  if (PROTECTED_EXACT.includes(name)) return 'main';
  const pre = PROTECTED_PREFIXES.find((p) => name.startsWith(p));
  if (pre) return pre;
  if (open.has(name)) return 'open PR';
  return null;
}

/** PURE. `git for-each-ref --format='%(refname)%09%(objectname)%09%(committerdate:iso-strict)' refs/remotes/origin` -> [{ name, sha, date }]. `origin/HEAD` is skipped. */
export function parseRemoteBranches(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [ref, sha, date] = line.split('\t');
    const m = /^refs\/remotes\/origin\/(.+)$/.exec(ref ?? '');
    if (m && m[1] === 'HEAD') continue;   // origin/HEAD is a symbolic ref, not a branch
    if (!m || !/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error(`unreadable branch line: ${line.slice(0, 80)}`);
    out.push({ name: m[1], sha, date: date ?? '' });
  }
  return out;
}

/** PURE. The ticket id in a branch name (t731, t/731, feat/t731-x), or null. */
export function ticketOf(name) {
  const m = /(?:^|[^a-z0-9])t\/?(\d{1,5})(?!\d)/i.exec(name);
  return m ? `t/${m[1]}` : null;
}

/** PURE. The merge state from the two git facts. `cherryLines`: the output of `git cherry origin/main <tip>`. */
export function mergeStateOf({ isAncestor, cherryLines }) {
  if (isAncestor) return { state: 'ancestor', unmerged: 0 };
  const plus = cherryLines.filter((l) => l.startsWith('+')).length;
  return plus === 0 ? { state: 'patch-equivalent', unmerged: 0 } : { state: 'unmerged', unmerged: plus };
}

/**
 * PURE. The report from already-read facts. `branches`: [{ name, sha, date, state?, unmerged? }] for the unprotected ones is
 * not needed here: pass every branch with its mergeState filled in by the caller for those it computed.
 */
export function buildReport({ branches, open, merge }) {
  const lines = [];
  const counts = { withoutPr: 0, ancestor: 0, patchEquivalent: 0, unmerged: 0, protected: 0 };
  for (const b of branches) {
    if (protectedReason(b.name, open)) { counts.protected++; continue; }
    const m = merge(b);
    countState(counts, m);
    lines.push(branchLine(b, m));
  }
  return { lines, summary: summaryOf(counts), counts };
}

function countState(counts, m) {
  counts.withoutPr++;
  if (m.state === 'ancestor') counts.ancestor++;
  else if (m.state === 'patch-equivalent') counts.patchEquivalent++;
  else counts.unmerged++;
}
function branchLine(b, m) {
  const detail = m.state === 'unmerged' ? `unmerged: ${m.unmerged} commit${m.unmerged === 1 ? '' : 's'}` : m.state;
  return `remote-branch: ${detail} ${b.name} tip=${b.sha.slice(0, 9)} pushed=${b.date.slice(0, 10)} ticket=${ticketOf(b.name) ?? 'none'}`;
}
function summaryOf(counts) {
  return `remote branches: ${counts.withoutPr} without a PR; ${counts.ancestor} ancestor, ${counts.patchEquivalent} patch-equivalent, ${counts.unmerged} unmerged; ${counts.protected} protected (report only, nothing deleted)`;
}

/** Ends a command and everything it started: a git or gh that outlives its limit must not outlive the run. */
function killTree(child) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000, windowsHide: true });
    else process.kill(-child.pid, 'SIGKILL');
  } catch (err) {
    console.warn(`WARN remote-branch-report: could not kill the process tree of pid ${child.pid} (${String(err?.message ?? err).split('\n')[0]}); killing the process itself.`);
  }
  child.kill('SIGKILL');
}

/**
 * t/2986: runs a command without blocking, with a time limit. Resolves its stdout; rejects with `status` on a non-zero exit, or with
 * `timedOut` after killing the whole process tree. It does not wait for the pipes of a timed-out command: a surviving child could hold them.
 */
export function runCommand(file, args, { timeoutMs = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    let out = '';
    let errText = '';
    let timer = null;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { errText += d; });
    child.on('error', (err) => settle(reject, err));
    child.on('close', (status) => {
      if (status === 0) settle(resolve, out);
      else settle(reject, Object.assign(new Error(`${file} ${args[0]} exited ${status}: ${errText.trim().split('\n')[0]}`), { status }));
    });
    if (timeoutMs !== null) {
      timer = setTimeout(() => {
        killTree(child);
        child.stdout.destroy();
        child.stderr.destroy();
        settle(reject, Object.assign(new Error(`${file} ${args[0]} timed out after ${Math.round(timeoutMs / 1000)} s and was killed`), { timedOut: true }));
      }, timeoutMs);
    }
  });
}

/** `owner/repo` from origin's URL. */
export function repoSlugOf(url) {
  const m = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(String(url ?? '').trim());
  return m ? m[1] : null;
}

/** How long one branch's git call may take in a bounded run, so one bad branch cannot use the whole budget on every run. */
export const BRANCH_CALL_MS = 60_000;

/**
 * Reads origin's branches and the open PRs and returns { evaluated, lines, summary, counts, reason }. Never throws. Report only unless `deleteMerged`.
 * `fetch`: false skips the fetch (tests that built the remote-tracking refs themselves).
 * t/2986: the pass costs one `git cherry` per branch and outgrew the scheduled stage. With a `deadline` (ms since the epoch) every git and gh
 * call is limited to the time left and nothing starts after it. Each line goes to `onLine` as it is judged; a partial report returns `cursor`,
 * and `resumeAfter` starts the next one after it (by name, wrapping).
 */
export async function remoteBranchPass({ gitFn = (args, o) => runCommand('git', args, o), ghFn = (args, o) => runCommand('gh', args, o), repoSlug, fetch = true, deleteMerged = false, now = new Date(), deadline = null, resumeAfter = null, onLine = () => {}, clock = Date.now, branchCallMs = BRANCH_CALL_MS } = {}) {
  const fail = (reason) => ({ evaluated: false, lines: [], summary: `remote branches: could not evaluate (${reason}); nothing listed as merged`, counts: null, reason });
  const expired = () => deadline !== null && clock() >= deadline;
  if (expired()) return { ...fail('no time left'), partial: true, cursor: resumeAfter, summary: 'remote branches: partial: no time left to start the report' };
  // Every external call goes through here: limited to the time left (and to `cap`), refused once the deadline has passed.
  const bounded = async (fn, args, cap = null) => {
    if (deadline === null) return fn(args, {});
    const left = deadline - clock();
    if (left <= 0) throw Object.assign(new Error('no time left'), { timedOut: true, byDeadline: true });
    const timeoutMs = cap === null ? left : Math.min(cap, left);
    try { return await fn(args, { timeoutMs }); } catch (err) {
      if (err?.timedOut) err.byDeadline = timeoutMs >= left;
      throw err;
    }
  };
  const run = (args, cap) => bounded(gitFn, args, cap);
  const firstLine = (err) => String(err?.message ?? err).split('\n')[0].slice(0, 120);
  let slug = repoSlug;
  try {
    if (!slug) slug = repoSlugOf(await run(['remote', 'get-url', 'origin']));
    if (!slug) return fail('origin is not a GitHub repository');
    if (fetch) await run(['fetch', '--prune', '--quiet', 'origin']);
    await run(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main']);
  } catch (err) {
    return fail(`git: ${firstLine(err)}`);
  }
  let branches;
  try {
    branches = parseRemoteBranches(await run(['for-each-ref', '--format=%(refname)%09%(objectname)%09%(committerdate:iso-strict)', 'refs/remotes/origin']));
  } catch (err) {
    return fail(`branch list: ${firstLine(err)}`);
  }
  const readOpen = async () => {
    const set = new Set();
    const out = await bounded(ghFn, ['api', '--paginate', `repos/${slug}/pulls?state=open&per_page=100`, '--jq', '.[] | [.head.ref, (.head.repo.full_name // "")] | @json']);
    for (const l of out.split(/\r?\n/).filter((x) => x.trim())) {
      const [ref, full] = JSON.parse(l);
      if (typeof ref !== 'string' || !ref) throw new Error('a PR without a head ref');
      if (full === slug) set.add(ref);   // a fork's branch of the same name is not this repository's branch
    }
    return set;
  };
  let open;
  try { open = await readOpen(); } catch (err) {
    return fail(`open PR list: ${firstLine(err)}`);
  }
  const judged = [];
  const judge = async (b) => {
    let isAncestor = false;
    try { await run(['merge-base', '--is-ancestor', b.sha, 'refs/remotes/origin/main'], branchCallMs); isAncestor = true; } catch (e) { if (e?.status !== 1) throw e; }
    const cherryLines = isAncestor ? [] : (await run(['cherry', 'refs/remotes/origin/main', b.sha], branchCallMs)).split(/\r?\n/).filter(Boolean);
    const m = mergeStateOf({ isAncestor, cherryLines });
    judged.push({ name: b.name, sha: b.sha, date: b.date, state: m.state });
    return m;
  };
  // for-each-ref lists by name, so "after the cursor, then the rest" covers every branch over successive partial runs.
  const ordered = resumeAfter ? [...branches.filter((b) => b.name > resumeAfter), ...branches.filter((b) => b.name <= resumeAfter)] : branches;
  const total = branches.filter((b) => !protectedReason(b.name, open)).length;
  const counts = { withoutPr: 0, ancestor: 0, patchEquivalent: 0, unmerged: 0, protected: 0 };
  const lines = [];
  const emit = (line) => { lines.push(line); onLine(line); };
  let partial = false;
  let judgedLast = null;
  for (const b of ordered) {
    if (protectedReason(b.name, open)) { counts.protected++; continue; }
    if (expired()) { partial = true; break; }
    let m;
    try { m = await judge(b); } catch (err) {
      if (err?.timedOut && err.byDeadline) { partial = true; break; }
      if (!err?.timedOut) return fail(`merge state: ${firstLine(err)}`);
      // One branch over its own limit: said, not listed as anything, and passed so the next run does not stall on it.
      judgedLast = b.name;
      emit(`WARN remote-branch: not judged, git timed out: ${b.name} tip=${b.sha.slice(0, 9)}`);
      continue;
    }
    countState(counts, m);
    judgedLast = b.name;
    emit(branchLine(b, m));
  }
  const candidates = deletionCandidates(judged, { now });
  for (const c of candidates) lines.push(`remote-branch-delete-candidate: ${c.name} sha=${c.sha} pushed=${c.date.slice(0, 10)} state=${c.state}`);
  let deleted = 0;
  let deleteNote = deleteMerged ? '' : ' (report only, nothing deleted)';
  if (partial && deleteMerged) deleteNote = ' (partial report, nothing deleted)';
  if (deleteMerged && !partial && candidates.length) {
    let fresh = null;
    try { fresh = await readOpen(); } catch (err) {
      lines.push(`WARN remote-branch: not deleting anything, the fresh open-PR read failed (${firstLine(err).slice(0, 100)})`);
    }
    if (fresh) {
      for (const c of candidates) {
        if (fresh.has(c.name)) { lines.push(`remote-branch: kept ${c.name}: a PR was opened since the first read`); continue; }
        try {
          await run(['push', '--quiet', `--force-with-lease=refs/heads/${c.name}:${c.sha}`, 'origin', `:refs/heads/${c.name}`]);
          deleted++;
          lines.push(`remote-branch: DELETED ${c.name} sha=${c.sha} (restore: git push origin ${c.sha}:refs/heads/${c.name})`);
        } catch (err) {
          lines.push(`WARN remote-branch: could not delete ${c.name} sha=${c.sha}: ${firstLine(err)}`);
        }
      }
    }
    deleteNote = `; ${deleted} deleted`;
  }
  const cursor = partial ? (judgedLast ?? resumeAfter) : null;
  const note = partial ? `partial: ${counts.withoutPr} of ${total} judged this run, the next run starts after ${cursor ?? 'the beginning'}; ` : '';
  const summary = summaryOf(counts).replace(' (report only, nothing deleted)', '').replace('remote branches: ', `remote branches: ${note}`)
    + `; ${candidates.length} delete candidate${candidates.length === 1 ? '' : 's'}${deleteNote}`;
  return { evaluated: true, lines, summary, counts: { ...counts, candidates: candidates.length, deleted }, partial, cursor };
}
