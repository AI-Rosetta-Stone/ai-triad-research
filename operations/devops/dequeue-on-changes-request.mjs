// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3285 (TL t/3285#3): a change request must stop a PR that is already armed or queued. The merge queue judges the merge group's
// commit, whose merge-approval verdict is posted once, so a later failing verdict on the PR head does not eject the entry (#8647).
// This dequeues and disarms such a PR with disarm-pr.mjs, and says so on the PR. It never runs PR code.
//
//   node operations/devops/dequeue-on-changes-request.mjs <owner>/<repo> --head=<sha>   (the review event: PRs holding this commit, and every armed or queued one)
//   node operations/devops/dequeue-on-changes-request.mjs <owner>/<repo> --all          (the scheduled backstop: every armed or queued PR)
//
// Exit 0: nothing to do, or every PR with an outstanding request is out. Exit 1: one could not be read or removed, or had already
// merged. With --all, GITHUB_OUTPUT gets `swept=true` when the PR list was read and the token was not refused, and `skip=<numbers>`
// for every PR with an outstanding request, and every one that could not be read: enqueue-sweep's enqueue steps need the first and leave the second alone (TL t/3285#15).
// A race remains and is accepted (TL ruling #5): a request in the last seconds before the merge loses, and is reported.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { disarmPR } from './disarm-pr.mjs';
import { outstandingRequests } from './merge-approval-verdict.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';
import { canonicalRole, REQUIRES_ROLES, REQUIRES_LEFT_TO_OTHER_GATES } from './role-review-verdicts.mjs';

const SHA_RE = /^[0-9a-f]{40}$/;
// Any 401 or 403 is a refusal unless it says it is a rate limit: an unclear authorization failure stops the enqueues.
const REFUSED_RE = /HTTP 40[13]|Bad credentials|Resource not accessible|forbidden|permission|not authorized/i;
export const tokenRefused = (text) => REFUSED_RE.test(text) && !/rate limit/i.test(text);

// Security t/3285#10: a role is printed only from this closed list. A role name comes out of a review body, so it is never copied.
const PRINTABLE_ROLES = [...REQUIRES_ROLES, ...REQUIRES_LEFT_TO_OTHER_GATES, 'DevOps Lead'];
export function printableRoles(roles) {
  const key = (r) => String(r ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const named = roles.map((r) => PRINTABLE_ROLES.find((k) => key(k) === key(canonicalRole(r))) ?? 'a reviewer');
  return [...new Set(named)].join(', ');
}

/** One line of an error. A JSON parse error quotes the reply, which can be review text, so it is replaced. */
const errText = (err) => (err instanceof SyntaxError ? 'the reply was not JSON' : String(err?.message ?? err).split('\n')[0]);

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
}

/** `gh api --paginate --slurp`: an array of pages, flattened. A read that is not that shape throws. */
function list(ghFn, path) {
  const pages = JSON.parse(ghFn(['api', '--paginate', '--slurp', path]));
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error(`${path} did not return a list`);
  return pages.flat();
}

const QUEUE_QUERY =
  'query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,baseRefName:"main",first:100,after:$endCursor){' +
  'pageInfo{hasNextPage endCursor}nodes{number isInMergeQueue autoMergeRequest{enabledAt}}}}}';

/** Numbers of the open PRs into main that are armed or queued. */
export function armedOrQueued(repo, ghFn = gh) {
  const [owner, name] = repo.split('/');
  const pages = JSON.parse(ghFn(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${QUEUE_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]));
  return pages.flatMap((p) => {
    const nodes = p?.data?.repository?.pullRequests?.nodes;
    if (!Array.isArray(nodes)) throw new Error('the open-PR read returned no list');
    return nodes.filter((n) => n.isInMergeQueue || n.autoMergeRequest).map((n) => n.number);
  });
}

// How the merged-too-late comment starts. A Bot's comment that starts so means this PR has been told.
const TOO_LATE = '**t/3285 ALERT (owner and Tech Lead):** this PR merged as';

/** The PR's state and the roles whose change request is outstanding, both read now. */
export function readRequests(repo, number, ghFn = gh) {
  const pr = JSON.parse(ghFn(['api', `repos/${repo}/pulls/${number}`]));
  const all = list(ghFn, `repos/${repo}/issues/${number}/comments?per_page=100`);
  // Merged: only the reviews submitted before it merged count, and no comment (TL t/3285#15), as in the PR doctor's check.
  const reviews = list(ghFn, `repos/${repo}/pulls/${number}/reviews?per_page=100`).filter((r) => !pr.merged_at || Date.parse(r.submitted_at) <= Date.parse(pr.merged_at));
  const comments = pr.merged_at ? [] : all;
  const alerted = all.some((c) => c?.user?.type === 'Bot' && String(c.body).startsWith(TOO_LATE));
  const roles = outstandingRequests({ reviews, comments, headSha: pr.head?.sha }, REVIEWER_APP_REST_LOGIN).map((b) => b.role);
  return { number, state: pr.state, merged: Boolean(pr.merged_at), mergeSha: pr.merge_commit_sha, headSha: pr.head?.sha, base: pr.base?.ref, roles, alerted };
}

/** One PR. Returns { number, outcome: 'clear' | 'not-queued' | 'removed' | 'too-late' | 'failed', detail }. */
export function handlePR(repo, number, { gh: ghFn = gh, log = (m) => console.log(m), disarm = disarmPR } = {}) {
  let pr;
  try {
    pr = readRequests(repo, number, ghFn);
  } catch (err) {
    return { number, outcome: 'failed', detail: `could not read the PR, its reviews or comments (${errText(err)})` };
  }
  if (pr.base !== 'main' || pr.roles.length === 0) return { number, outcome: 'clear', detail: 'no outstanding change request into main' };
  const who = printableRoles(pr.roles);
  const say = (body) => {
    try { ghFn(['api', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]); } catch (err) { log(`WARN: #${number}: the PR comment could not be posted (${errText(err)})`); }
  };
  const tooLate = (mergeSha) => {
    if (!pr.alerted) say(`${TOO_LATE} \`${mergeSha}\` with a change request outstanding from ${who}.`);
    else return { number, outcome: 'not-queued', detail: `merged as ${mergeSha}; the PR already carries the alert` };
    return { number, outcome: 'too-late', detail: `merged as ${mergeSha} with a change request outstanding from ${who}` };
  };
  if (pr.merged) return tooLate(pr.mergeSha);
  if (pr.state !== 'open') return { number, outcome: 'not-queued', detail: 'closed' };
  let done;
  let failure;
  try {
    done = disarm(repo, number, { gh: ghFn, log });
  } catch (err) {
    failure = errText(err);
  }
  // It can merge between the first read and here, or during the removal: an empty or clean read-back does not show that.
  let after;
  try {
    after = JSON.parse(ghFn(['api', `repos/${repo}/pulls/${number}`]));
  } catch (err) {
    failure ??= `could not confirm it had not merged (${errText(err)})`;
  }
  if (after?.merged_at) return tooLate(after.merge_commit_sha);
  if (failure) {
    say(`**t/3285 ALERT (owner and Tech Lead):** a change request from ${who} is outstanding and this PR could NOT be confirmed out of the merge queue. Run \`node operations/devops/disarm-pr.mjs ${repo} ${number}\` now.`);
    return { number, outcome: 'failed', detail: failure };
  }
  if (done.did.length === 0) return { number, outcome: 'not-queued', detail: `outstanding from ${who}; it was neither armed nor queued` };
  say(`t/3285: taken out of the merge queue (${done.did.join(', ')}) because a change request from ${who} is outstanding. It goes back in only by \`enqueue-pr.mjs\`, after the same role approves.`);
  return { number, outcome: 'removed', detail: `outstanding from ${who}: ${done.did.join(', ')}` };
}

/**
 * The PRs to look at. The event path never trusts the SHA lookup alone: the head can move, and the lookup can miss, between the
 * review and this run, so every armed or queued PR is read too. The SHA adds a PR that has already merged, so a lost race is reported.
 */
export function targets(repo, { head, all }, ghFn = gh, log = (m) => console.log(m)) {
  if (all) return { numbers: armedOrQueued(repo, ghFn), problems: [] };
  if (!SHA_RE.test(head ?? '')) throw new Error(`--head must be a 40-hex commit SHA, got ${JSON.stringify(head)}`);
  const problems = [];
  let named = [];
  try {
    named = list(ghFn, `repos/${repo}/commits/${head}/pulls?per_page=100`).map((p) => p.number);
    if (!named.length) log(`WARN: dequeue-on-changes-request: no PR found for ${head}; reading every armed or queued PR instead`);
  } catch (err) {
    problems.push(`the PRs for ${head} could not be read (${errText(err)})`);
  }
  return { numbers: [...new Set([...named, ...armedOrQueued(repo, ghFn)])], problems };
}

export function run(repo, opts, { gh: rawGh = gh, log = (m) => console.log(m), disarm = disarmPR } = {}) {
  let refused = false;
  const ghFn = (args) => {
    try { return rawGh(args); } catch (err) {
      if (tokenRefused(String(err?.stderr || err?.message || ''))) refused = true;
      throw err;
    }
  };
  const { numbers, problems } = targets(repo, opts, ghFn, log);
  log(`dequeue-on-changes-request: ${opts.all ? 'armed or queued PRs' : `PRs for head ${opts.head}, plus armed or queued`}: ${numbers.length ? numbers.map((n) => `#${n}`).join(', ') : 'none'}`);
  for (const p of problems) log(`::error::dequeue-on-changes-request: ${p}`);
  const results = numbers.map((n) => handlePR(repo, n, { gh: ghFn, log, disarm }));
  for (const r of results) log(`${r.outcome === 'failed' || r.outcome === 'too-late' ? '::error::' : ''}dequeue-on-changes-request: #${r.number}: ${r.outcome}: ${r.detail}`);
  if (refused) log('::error::dequeue-on-changes-request: the token was refused, so this run enqueues nothing');
  return { ok: !refused && !problems.length && !results.some((r) => r.outcome === 'failed' || r.outcome === 'too-late'), refused, results };
}

/** The CLI. Returns the exit code. */
export function main(argv, { gh: ghFn = gh, env = process.env, log = (m) => console.log(m), error = (m) => console.error(m) } = {}) {
  const [repo, ...flags] = argv;
  const head = flags.find((f) => f.startsWith('--head='))?.slice(7);
  const all = flags.includes('--all');
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo ?? '') || all === Boolean(head)) {
    error('Usage: node operations/devops/dequeue-on-changes-request.mjs <owner>/<repo> (--head=<sha> | --all)');
    return 2;
  }
  try {
    const r = run(repo, { head, all }, { gh: ghFn, log });
    // Every PR with an outstanding request, removed or not: no later step of this run may put it back.
    const skip = r.results.filter((x) => x.outcome !== 'clear').map((x) => x.number);
    if (all && !r.refused && env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `skip=${skip.join(',')}\nswept=true\n`);
    return r.ok ? 0 : 1;
  } catch (err) {
    error(`::error::dequeue-on-changes-request: ${errText(err)}. Nothing was judged; run disarm-pr.mjs by hand for any PR with a change request.`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
