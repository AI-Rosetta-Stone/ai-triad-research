// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/76 step 2 (TL go p/12#359): the runner the t1-approval-guard workflow calls in a SEPARATE,
// continue-on-error step AFTER `Evaluate T1 approval`. It reads what approvalReuseVerdict
// (approval-reuse-shadow.mjs) needs, decides, and prints exactly ONE tally line per run. It is
// report-only:
//   * it makes no GitHub write call (no comment, no check run, no label, no review);
//   * it never throws and never outlasts its deadline: runShadowSafely turns a throw and a hang past
//     the deadline into a tally line too, so none of them can move the guard's conclusion
//     (gate-signal-integrity rule 4);
//   * git work is bounded by the same deadline (each call's timeout is the time that is left).
// Loaded by the workflow from the BASE branch's live tip, never from the PR (TL condition 1).
//
// ONE COUNTABLE LINE PER OUTCOME (TL t/76#21 item 1). Every run that has a PR prints one line
//   t/76 shadow: pr=N A=<sha|none> H=<sha|none> baseA=<sha|none> baseH=<sha|none> verdict=V reason=R
// with V one of would_reuse | refuse | skip. `skip` means the run did not apply (reason 'not a
// candidate: ...' or 'base is <ref>'), so a tally can tell 'not applicable' from 'never ran'. A
// timeout (reason 'timeout') and a crash (reason 'error: <first line>') are `refuse` lines carrying
// whatever was known when they happened. Warnings never contain `pr=`, so counting `t/76 shadow: pr=`
// counts outcomes exactly once.
//
// Mechanics proven on the real repo (t/76#14, #17): a depth-1, blob-less fetch of A, H and both bases
// by SHA takes about 2 s even for a head a force-push replaced, and `git merge-tree` then runs
// (fetching the few blobs it needs on demand). If any of that fails the verdict is a refusal.

import { approvalReuseVerdict, pickReusableApproval } from './approval-reuse-shadow.mjs';

export const SHADOW_DEADLINE_MS = 60_000;

const firstLine = (err) => String(err?.message ?? err).split(/\r?\n/)[0];

// The tally line: parseable key=value pairs (TL condition 4).
export function formatShadowLine({ prNumber, approvedSha, headSha, baseA, baseH, verdict, reason }) {
  const s = (v) => (v ? String(v) : 'none');
  const one = String(reason ?? '').replace(/\s+/g, ' ').trim();
  return `t/76 shadow: pr=${s(prNumber)} A=${s(approvedSha)} H=${s(headSha)} baseA=${s(baseA)} baseH=${s(baseH)} verdict=${verdict} reason=${one}`;
}

// Runs fn() and NEVER rejects. 'ok' | 'threw' | 'timeout'. `context` is a mutable object the work fills
// in as it learns things ({ prNumber, approvedSha, headSha, baseA, baseH }); a timeout or a crash prints
// ONE tally line from whatever it holds. A warning (no `pr=`) says what happened. The timer is cleared
// either way.
export async function runShadowSafely(fn, { timeoutMs = SHADOW_DEADLINE_MS, context = {}, warn = () => {}, notice = () => {} } = {}) {
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'timeout' }), Math.max(1, timeoutMs)); });
  const line = (reason) => formatShadowLine({ ...context, verdict: 'refuse', reason });
  try {
    const outcome = await Promise.race([
      Promise.resolve().then(fn).then((value) => ({ status: 'ok', value }), (err) => ({ status: 'threw', err })),
      deadline,
    ]);
    if (outcome.status === 'timeout') {
      warn(`t/76 shadow: did not finish within ${timeoutMs} ms and was ignored (the guard's conclusion is unaffected).`);
      notice(line('timeout'));
    } else if (outcome.status === 'threw') {
      warn(`t/76 shadow: crashed and was ignored (${firstLine(outcome.err)}); the guard's conclusion is unaffected.`);
      notice(line(`error: ${firstLine(outcome.err)}`));
    } else if (outcome.value?.line) {
      notice(outcome.value.line);
    }
    return outcome.status === 'ok' ? { status: 'ok', value: outcome.value } : { status: outcome.status };
  } catch (err) {
    // Unreachable in practice (every branch above is caught); kept so this function can never reject.
    warn(`t/76 shadow: internal error ignored (${firstLine(err)}).`);
    return { status: 'threw' };
  } finally {
    clearTimeout(timer);
  }
}

// Reads, decides, formats. Injected: getMergeBase(sha) -> sha (async), fetchObjects(shas) (async),
// readDiff(base, head) (async text), git(args, {input}) -> {status, stdout, stderr}. `ctx` (optional,
// mutated) lets a timeout or crash line carry what is already known. ALWAYS returns a `line`: a
// `skip` line when the PR has no reviewer-App approval at an older head ('not a candidate: ...'), else
// the verdict line.
export async function shadowForPr({ prNumber, headSha, reviews, reviewerAppLogin, getMergeBase, fetchObjects, readDiff, git, ctx = {} }) {
  Object.assign(ctx, { prNumber, headSha });
  const picked = pickReusableApproval({ reviews, reviewerAppLogin, headSha });
  const A = picked.review?.commit_id;
  if (!A) {
    return { candidate: false, verdict: 'skip', line: formatShadowLine({ prNumber, headSha, verdict: 'skip', reason: `not a candidate: ${picked.refusal}` }) };
  }
  ctx.approvedSha = A;
  let baseA = null;
  let baseH = null;
  try {
    baseA = await getMergeBase(A);
    ctx.baseA = baseA;
    baseH = await getMergeBase(headSha);
    ctx.baseH = baseH;
    await fetchObjects([A, headSha, baseA, baseH]);
  } catch (err) {
    const reason = `could not read the commits: ${firstLine(err)}`;
    return { candidate: true, verdict: 'refuse', line: formatShadowLine({ prNumber, approvedSha: A, headSha, baseA, baseH, verdict: 'refuse', reason }) };
  }
  // approvalReuseVerdict reads diffs synchronously, so fetch both first (readDiff is async here).
  const diffs = new Map();
  try {
    diffs.set(`${baseA}..${A}`, await readDiff(baseA, A));
    diffs.set(`${baseH}..${headSha}`, await readDiff(baseH, headSha));
  } catch (err) {
    const reason = `could not read a diff: ${firstLine(err)}`;
    return { candidate: true, verdict: 'refuse', line: formatShadowLine({ prNumber, approvedSha: A, headSha, baseA, baseH, verdict: 'refuse', reason }) };
  }
  const v = approvalReuseVerdict({ reviews, reviewerAppLogin, headSha, baseA, baseH, git, readDiff: (b, h) => diffs.get(`${b}..${h}`) });
  return { candidate: true, verdict: v.verdict, line: formatShadowLine({ prNumber, approvedSha: v.approvedSha ?? A, headSha, baseA, baseH, verdict: v.verdict, reason: v.reason }) };
}

// The four GitHub reads the shadow makes, in one place so a fake Octokit can test them (TL t/76#24
// deferred list). `abortable()` returns the per-call request options: { signal, retries: 0 }.
// LIVE PROBE against the exact client stack github-script v9 ships (@octokit/core 7.0.8 +
// plugin-retry 8.1.1 + plugin-paginate-rest, a server that never answers; t/76 comment of 2026-12-05):
//   * `request: { signal }` DOES reach fetch for github.rest.*() and github.request();
//   * but plugin-retry treats the abort as a 500 and backs off 1 s, 4 s, 9 s: a 0.4 s abort took 14.4 s.
//     `request: { retries: 0 }` per call makes it 0.42 s. So every call carries retries: 0.
//   * github.paginate() did NOT abort at all (still pending after 20 s, signal ignored), so the reviews
//     are listed with an explicit page loop of rest calls, each with the signal.
export const MAX_REVIEW_PAGES = 10;

export function makeReaders({ github, owner, repo, abortable }) {
  const opt = () => ({ request: abortable() });
  return {
    getPull: async (pullNumber) => (await github.rest.pulls.get({ owner, repo, pull_number: pullNumber, ...opt() })).data,
    listReviews: async (pullNumber) => {
      const out = [];
      for (let page = 1; page <= MAX_REVIEW_PAGES; page++) {
        const { data } = await github.rest.pulls.listReviews({ owner, repo, pull_number: pullNumber, per_page: 100, page, ...opt() });
        out.push(...data);
        if (data.length < 100) return out;
      }
      throw new Error(`more than ${MAX_REVIEW_PAGES * 100} reviews; not read`);
    },
    getMergeBase: async (sha) => (await github.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `main...${sha}`, per_page: 1, ...opt() })).data.merge_base_commit.sha,
    readDiff: async (base, head) => String((await github.request('GET /repos/{owner}/{repo}/compare/{basehead}', { owner, repo, basehead: `${base}...${head}`, mediaType: { format: 'diff' }, ...opt() })).data),
  };
}
