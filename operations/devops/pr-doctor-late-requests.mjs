// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3285 (TL t/3285#7): the alert for a change request that lost the race. It reads the PRs' LIVE state, not the alert comment, so it
// works when dequeue-on-changes-request never ran or could not comment. Reads only. Two cases:
//   - merged in the last 24 h with a request that was outstanding WHEN it merged;
//   - open, still armed or queued, with a request outstanding for more than 10 minutes.
// A request made only as a comment is not found on a merged PR: candidates are PRs carrying a CHANGES_REQUESTED review (TL t/3285#7: reviewers use a review).

import { outstandingRequests } from './merge-approval-verdict.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';
import { printableRoles } from './dequeue-on-changes-request.mjs';

export const LATE_MERGED_HOURS = 24;
export const LATE_QUEUED_MINUTES = 10;

const QUERY =
  'query($q:String!,$endCursor:String){search(query:$q,type:ISSUE,first:50,after:$endCursor){pageInfo{hasNextPage endCursor}' +
  'nodes{... on PullRequest{number isInMergeQueue autoMergeRequest{enabledAt} reviews(states:CHANGES_REQUESTED){totalCount}}}}}';

function pages(ghRead, args) {
  const out = JSON.parse(ghRead(['api', ...args]));
  if (!Array.isArray(out)) throw new Error('a paginated read did not return pages');
  return out;
}
const list = (ghRead, path) => pages(ghRead, ['--paginate', '--slurp', path]).flat();

function candidates(ghRead, q) {
  return pages(ghRead, ['graphql', '--paginate', '--slurp', '-f', `query=${QUERY}`, '-f', `q=${q}`]).flatMap((p) => {
    const nodes = p?.data?.search?.nodes;
    if (!Array.isArray(nodes)) throw new Error('the PR search returned no list');
    return nodes.filter((n) => n?.reviews?.totalCount > 0);
  });
}

/**
 * IMPURE (gh reads). Returns { found, failed }: `failed` names every part that could not be read, and the caller must then report the
 * check as NOT done, never as clean.
 */
export function findLateRequests({ repo, ghRead, nowMs }) {
  const failed = [];
  const found = [];
  const since = new Date(nowMs - LATE_MERGED_HOURS * 3600_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const scopes = [
    ['merged', `repo:${repo} is:pr is:merged base:main merged:>=${since}`, () => true],
    ['queued', `repo:${repo} is:pr is:open base:main`, (n) => n.isInMergeQueue || n.autoMergeRequest],
  ];
  for (const [kind, q, keep] of scopes) {
    let numbers;
    try { numbers = candidates(ghRead, q).filter(keep).map((n) => n.number); } catch (e) { failed.push(`${kind} PRs: ${String(e?.message ?? e).split('\n')[0]}`); continue; }
    for (const number of numbers) {
      try {
        const pr = JSON.parse(ghRead(['api', `repos/${repo}/pulls/${number}`]));
        const until = kind === 'merged' ? Date.parse(pr.merged_at) : nowMs;
        if (!Number.isFinite(until)) throw new Error('no merge time');
        // Only what had been said when it merged: a request or an approval written afterwards changes neither way.
        const reviews = list(ghRead, `repos/${repo}/pulls/${number}/reviews?per_page=100`).filter((r) => Date.parse(r.submitted_at) <= until);
        const comments = list(ghRead, `repos/${repo}/issues/${number}/comments?per_page=100`).filter((c) => Date.parse(c.created_at) <= until);
        let requests = outstandingRequests({ reviews, comments, headSha: pr.head?.sha }, REVIEWER_APP_REST_LOGIN);
        if (kind === 'queued') requests = requests.filter((r) => nowMs - Date.parse(r.at) > LATE_QUEUED_MINUTES * 60_000);
        if (!requests.length) continue;
        found.push({ kind, number, headSha: pr.head?.sha, mergeSha: pr.merge_commit_sha, roles: requests.map((r) => r.role),
          title: pr.title ?? '', body: pr.body ?? '', headRef: pr.head?.ref ?? '', authorLogin: pr.user?.login ?? '', labels: (pr.labels ?? []).map((l) => l.name) });
      } catch (e) { failed.push(`#${number}: ${String(e?.message ?? e).split('\n')[0]}`); }
    }
  }
  return { found, failed };
}

/** PURE. One ping per PR and head to its owner and the Tech Lead. Already-recorded keys are not sent again. */
export function planLateRequestPings(found, { ledger, ownerOfPr, techLead, keyOf }) {
  const actions = [];
  for (const f of found) {
    const owner = ownerOfPr(f.number) ?? null;
    const need = f.kind === 'merged'
      ? `it MERGED as ${String(f.mergeSha).slice(0, 9)} with a change request outstanding from ${printableRoles(f.roles)}. Check what was not addressed.`
      : `it is still armed or queued with a change request outstanding from ${printableRoles(f.roles)}. Run \`node operations/devops/disarm-pr.mjs\` on it.`;
    for (const [who, to] of [['tl', techLead], ['owner', owner]]) {
      if (!to || (who === 'owner' && to === techLead)) continue;
      const key = keyOf(f.number, f.headSha, 'late-request', who);
      if (ledger.keys?.[key]) continue;
      actions.push({ pr: f.number, head: f.headSha, sha7: String(f.headSha).slice(0, 7), class: 'late-request', action: 'ping', mode: 'ping', acting: false, key, to, template: 'ping-late-request', need, reason: need });
    }
  }
  return actions;
}
