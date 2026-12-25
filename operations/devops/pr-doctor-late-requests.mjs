// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3285 (TL t/3285#7, #15): the alert for a change request that lost the race. It reads the PRs' LIVE state, not the alert comment,
// so it works when dequeue-on-changes-request never ran or could not comment. Reads only. Two cases, each with its own ledger key:
//   - merged: merged in the last 72 h with a change-request REVIEW that was outstanding when it merged;
//   - queued: open, still armed or queued, with a request (review or comment) outstanding for more than 10 minutes.
// It reports the late requests it finds. It is never proof there were none: on a merged PR, comments are not read, and a request
// dismissed after the merge is missed.

import { outstandingRequests } from './merge-approval-verdict.mjs';
import { REVIEWER_APP_REST_LOGIN } from './gate-file-change.mjs';
import { printableRoles } from './dequeue-on-changes-request.mjs';

export const LATE_MERGED_HOURS = 72;   // wider than a day, so an alert held back by the send cap or a failed run is not lost
export const LATE_QUEUED_MINUTES = 10;

const QUERY =
  'query($q:String!,$endCursor:String){search(query:$q,type:ISSUE,first:50,after:$endCursor){pageInfo{hasNextPage endCursor}' +
  'nodes{... on PullRequest{number isInMergeQueue autoMergeRequest{enabledAt} mergedAt headRefOid ' +
  'reviews(last:100){pageInfo{hasPreviousPage} nodes{state body submittedAt authorAssociation commit{oid} author{__typename login}}}}}}}';

function pages(ghRead, args) {
  const out = JSON.parse(ghRead(['api', ...args]));
  if (!Array.isArray(out)) throw new Error('a paginated read did not return pages');
  return out;
}
const list = (ghRead, path) => pages(ghRead, ['--paginate', '--slurp', path]).flat();

function search(ghRead, q) {
  return pages(ghRead, ['graphql', '--paginate', '--slurp', '-f', `query=${QUERY}`, '-f', `q=${q}`]).flatMap((p) => {
    const nodes = p?.data?.search?.nodes;
    if (!Array.isArray(nodes)) throw new Error('the PR search returned no list');
    return nodes.filter((n) => n?.number);
  });
}

/** One review of the search result in REST's shape, which outstandingRequests reads. GraphQL names an App without REST's `[bot]`. */
function asRest(r) {
  const login = r.author?.login && r.author.__typename === 'Bot' ? `${r.author.login}[bot]` : r.author?.login;
  return { state: r.state, body: r.body, submitted_at: r.submittedAt, author_association: r.authorAssociation, commit_id: r.commit?.oid, user: { login } };
}

/**
 * PURE. Whether a merged PR must be read in full: it has a request outstanding when it merged, judged from the search result with no
 * further call, or it has more reviews than the search returned. Nearly every merged PR is neither.
 */
function maybeAsked(n) {
  if (n.reviews?.pageInfo?.hasPreviousPage) return true;
  const until = Date.parse(n.mergedAt);
  if (!Number.isFinite(until)) return true;   // read it in full, which reports the missing merge time
  const reviews = (n.reviews?.nodes ?? []).map(asRest).filter((r) => Date.parse(r.submitted_at) <= until);
  return outstandingRequests({ reviews, comments: [], headSha: n.headRefOid }, REVIEWER_APP_REST_LOGIN).length > 0;
}

/** One PR read in full. Returns a finding or null. */
function judge(repo, number, kind, ghRead, nowMs) {
  const pr = JSON.parse(ghRead(['api', `repos/${repo}/pulls/${number}`]));
  const merged = kind === 'merged';
  const until = merged ? Date.parse(pr.merged_at) : nowMs;
  if (!Number.isFinite(until)) throw new Error('no merge time');
  // Merged: only the reviews submitted before it merged; a request or an approval written afterwards changes neither way.
  const reviews = list(ghRead, `repos/${repo}/pulls/${number}/reviews?per_page=100`).filter((r) => !merged || Date.parse(r.submitted_at) <= until);
  const comments = merged ? [] : list(ghRead, `repos/${repo}/issues/${number}/comments?per_page=100`);
  let requests = outstandingRequests({ reviews, comments, headSha: pr.head?.sha }, REVIEWER_APP_REST_LOGIN);
  if (!merged) requests = requests.filter((r) => nowMs - Date.parse(r.at) > LATE_QUEUED_MINUTES * 60_000);
  if (!requests.length) return null;
  return { kind, number, headSha: pr.head?.sha, mergeSha: pr.merge_commit_sha, roles: requests.map((r) => r.role),
    title: pr.title ?? '', body: pr.body ?? '', headRef: pr.head?.ref ?? '', authorLogin: pr.user?.login ?? '', labels: (pr.labels ?? []).map((l) => l.name) };
}

/**
 * IMPURE (gh reads). Returns { found, failed }: `failed` names every part that could not be read, and the caller must then report the
 * check as NOT done.
 */
export function findLateRequests({ repo, ghRead, nowMs }) {
  const failed = [];
  const found = [];
  const since = new Date(nowMs - LATE_MERGED_HOURS * 3600_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const scopes = [
    ['queued', `repo:${repo} is:pr is:open base:main`, (n) => n.isInMergeQueue || n.autoMergeRequest],
    ['merged', `repo:${repo} is:pr is:merged base:main merged:>=${since}`, maybeAsked],
  ];
  for (const [kind, q, keep] of scopes) {
    let numbers;
    try { numbers = search(ghRead, q).filter(keep).map((n) => n.number); } catch (e) { failed.push(`${kind} PRs: ${String(e?.message ?? e).split('\n')[0]}`); continue; }
    for (const number of numbers) {
      try { const f = judge(repo, number, kind, ghRead, nowMs); if (f) found.push(f); }
      catch (e) { failed.push(`#${number}: ${String(e?.message ?? e).split('\n')[0]}`); }
    }
  }
  return { found, failed };
}

/**
 * PURE. One ping per PR, head and case to its owner and the Tech Lead. Already-recorded keys are not sent again. The doctor sends as
 * `sender`, which chat will not ping: the Tech Lead's ping then says to forward it, and no owner ping is planned or recorded.
 */
export function planLateRequestPings(found, { repo, ledger, ownerOfPr, techLead, sender, keyOf }) {
  const actions = [];
  for (const f of found) {
    const owner = ownerOfPr(f.number) ?? null;
    const need = {
      merged: `it MERGED as ${String(f.mergeSha).slice(0, 9)} with a change request outstanding from ${printableRoles(f.roles)}. Check what was not addressed.`,
      queued: `it is still armed or queued with a change request outstanding from ${printableRoles(f.roles)}. Run \`node operations/devops/disarm-pr.mjs ${repo} ${f.number}\`.`,
    }[f.kind];
    for (const [who, to] of [['tl', techLead], ['owner', owner]]) {
      if (!to || (who === 'owner' && (to === techLead || to === sender))) continue;
      const key = keyOf(f.number, f.headSha, `late-${f.kind}`, who);
      if (ledger.keys?.[key]) continue;
      const forward = who === 'tl' && owner === sender ? ' Its owner is the collaborator this doctor sends as, so please forward it.' : '';
      actions.push({ pr: f.number, head: f.headSha, sha7: String(f.headSha).slice(0, 7), class: `late-${f.kind}`, action: 'ping', mode: 'ping', acting: false, late: true, key, to, template: 'ping-late-request', need: need + forward, reason: need });
    }
  }
  return actions;
}
