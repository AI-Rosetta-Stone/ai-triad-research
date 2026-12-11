// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2072 (PI decision D-153, t/1928#8): how long does a head wait for Quality's stamp? READ-ONLY report over merged and open PRs of one repo (gh GraphQL reads, no writes).
//
//   node operations/devops/quality-wait-report.mjs [--repo owner/name] [--since 2026-12-09] [--cutoff 2026-12-11T18:00:00Z] [--out <dir>] [--no-write]
//
// WHO COUNTS: every reviewer (TL, Security, Design, Quality) posts through ONE reviewer-App login, so only a review whose BODY starts `Approved (Quality` counts; every other review is EXCLUDED and counted by reason in the
// report. A stamp given while the PR was a DRAFT is excluded too (a draft is not waiting). WHICH HEAD: GitHub binds a review to the head at POSTING time, but Quality reviews the commit named in its body (`#N at <sha>`);
// that commit (when it is on the PR) is the head the wait runs from, else the commit the review is bound to.
// WAIT for one stamp = Quality's APPROVED review `submittedAt` minus the LATER of (a) that head commit's committedDate and (b) the PR's latest ReadyForReview event at or before the review.
// FIRST STAMP PER PR is reported too (from the later of PR creation and its first ready event to Quality's first stamp): the number a PR author feels; later stamps on one PR are re-stamps. Per day (UTC of the stamp): stamps, median and p90 wait in hours. BEFORE = stamps before --cutoff (default 12-11 18:00Z, the first 12-11 process changes), AFTER = from it on; the cutoff is a flag because
// t/2057 and t/2058 merge times are not known when this is written. The QUEUE = open, non-draft PRs whose current head has no Quality APPROVED review, oldest first, with the age since ready-with-this-head.
// RE-STAMPS THAT CARRY-OVER WOULD HAVE AVOIDED (t/2058): consecutive Quality stamps on one PR at heads C1 then C2 where the delta C1...C2 passes approval-carry-over's classifyDelta (test-only, no gate file, ancestry
// clean, no merge commit): counted when that module is present on this tree, otherwise reported as "not available".
//
// CAVEATS (printed in the report): committedDate is author-controlled and can precede the push (a rebase keeps the old date), so a wait can be OVERSTATED; the review request or ping is not available to the API, so the
// wait includes time before anyone asked Quality; Quality may stamp as a PR comment on the data repos (not counted, those repos are not read); a stamp can wait on the heavy-run lock queue, not on Quality's attention;
// a head Quality never stamped (superseded by a push) has no wait and shows only in re-stamp counts; "carried" stamps (merge-approval summary records) are not counted yet: t/2058 was not merged at the first run.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REPO = 'AI-Rosetta-Stone/ai-triad-research';
export const DEFAULT_CUTOFF = '2026-12-11T18:00:00Z';
const HOUR = 3600 * 1000;

/** PURE. The role named by an `Approved (<role>):` body, canonical for Quality aliases, or null. */
export function approvedRole(body) {
  const m = /^\s*Approved \(([^)\n]{1,60})\)/.exec(String(body ?? ''));
  if (!m) return null;
  const r = m[1].trim();
  return /^quality([- ]?(tl|tech ?lead))?$/i.test(r.replace(/[()]/g, '')) || /^quality\b/i.test(r) ? 'Quality' : r;
}

/** PURE. Median and p90 (nearest rank) of a list of numbers; null for an empty list. */
export function stats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, median: null, p90: null };
  const rank = (q) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1))];
  const median = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { n: v.length, median, p90: rank(0.9) };
}

/** PURE. Whether the PR was a draft at time `t` (ms): from its ready/convert-to-draft events, else from its current state. */
export function wasDraftAt(pr, t) {
  const ev = (pr.draftEvents ?? []).map((e) => ({ at: Date.parse(e.at), type: e.type })).filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
  if (!ev.length) return Boolean(pr.isDraft);
  let draft = ev[0].type === 'ready';   // the first event says what it was before
  for (const e of ev) { if (e.at > t) break; draft = e.type === 'convert'; }
  return draft;
}

/** PURE. The sha a Quality review names ("#N at <sha>") when it is a commit of the PR, else null. */
export function reviewedSha(body, commits) {
  const m = /\bat ([0-9a-f]{7,40})\b/i.exec(String(body ?? ''));
  if (!m) return null;
  const hit = (commits ?? []).filter((c) => c.oid.startsWith(m[1].toLowerCase()));
  return hit.length === 1 ? hit[0].oid : null;
}

/**
 * PURE. The Quality stamps of one PR (GraphQL node shape) and what was left out: { stamps, excluded: { other_role, not_approved, draft, no_commit_time, duplicate_head } }.
 * One stamp per head: the FIRST Quality APPROVED review at it. Stamp = { pr, head, at, startedAt, waitHours, wasDraft }.
 */
export function stampsOf(pr) {
  const commitAt = new Map((pr.commits ?? []).map((c) => [c.oid, Date.parse(c.committedDate)]));
  const ready = (pr.draftEvents ?? []).filter((e) => e.type === 'ready').map((e) => Date.parse(e.at)).filter(Number.isFinite).sort((a, b) => a - b);
  const excluded = { other_role: 0, not_approved: 0, draft: 0, no_commit_time: 0, duplicate_head: 0 };
  const seen = new Set(); const stamps = [];
  const reviews = [...(pr.reviews ?? [])].sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt));
  for (const r of reviews) {
    if (r.state !== 'APPROVED') { excluded.not_approved += 1; continue; }
    if (approvedRole(r.body) !== 'Quality') { excluded.other_role += 1; continue; }
    const at = Date.parse(r.submittedAt);
    if (wasDraftAt(pr, at)) { excluded.draft += 1; continue; }
    const head = reviewedSha(r.body, pr.commits) ?? r.commit;
    const c = head ? commitAt.get(head) : undefined;
    if (!Number.isFinite(at) || !Number.isFinite(c)) { excluded.no_commit_time += 1; continue; }
    if (seen.has(head)) { excluded.duplicate_head += 1; continue; }
    seen.add(head);
    const readyAt = ready.filter((t) => t <= at).pop();
    const startedAt = Math.max(c, readyAt ?? 0);
    stamps.push({ pr: pr.number, head, at, startedAt, waitHours: Math.max(0, (at - startedAt) / HOUR), wasDraft: readyAt != null && readyAt > c });
  }
  return { stamps, excluded };
}

/** PURE. The first Quality stamp of each PR measured from the later of PR creation and its first ready event: [{ pr, at, waitHours }]. */
export function firstStamps(prs) {
  const out = [];
  for (const pr of prs) {
    const { stamps } = stampsOf(pr);
    if (!stamps.length) continue;
    const first = [...stamps].sort((a, b) => a.at - b.at)[0];
    const created = Date.parse(pr.createdAt);
    const ready = (pr.draftEvents ?? []).filter((e) => e.type === 'ready').map((e) => Date.parse(e.at)).filter(Number.isFinite).sort((a, b) => a - b).filter((t) => t <= first.at).pop();
    const from = Math.max(Number.isFinite(created) ? created : 0, ready ?? 0);
    out.push({ pr: pr.number, at: first.at, waitHours: Math.max(0, (first.at - from) / HOUR) });
  }
  return out;
}

/** PURE. Per-day (UTC) rows plus the BEFORE/AFTER split. `cutoffMs`: stamps from it on are AFTER. */
export function summarize(stamps, cutoffMs) {
  const byDay = new Map();
  for (const s of stamps) { const d = new Date(s.at).toISOString().slice(0, 10); (byDay.get(d) ?? byDay.set(d, []).get(d)).push(s); }
  const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => ({ day, ...stats(list.map((s) => s.waitHours)) }));
  const split = (pred) => stats(stamps.filter(pred).map((s) => s.waitHours));
  return { days, before: split((s) => s.at < cutoffMs), after: split((s) => s.at >= cutoffMs), all: split(() => true) };
}

/** PURE. Open, non-draft PRs whose current head has no Quality stamp, oldest first: [{ pr, title, head, readySince, ageHours }]. */
export function queueOf(prs, nowMs) {
  const rows = [];
  for (const pr of prs) {
    if (pr.state !== 'OPEN' || pr.isDraft) continue;
    const head = pr.headRefOid;
    if (stampsOf(pr).stamps.some((s) => s.head === head)) continue;
    const c = (pr.commits ?? []).find((x) => x.oid === head);
    const cAt = c ? Date.parse(c.committedDate) : NaN;
    const ready = (pr.draftEvents ?? []).filter((e) => e.type === 'ready').map((e) => Date.parse(e.at)).filter(Number.isFinite).sort((a, b) => a - b).pop();
    const since = Math.max(Number.isFinite(cAt) ? cAt : 0, ready ?? 0) || Date.parse(pr.createdAt);
    rows.push({ pr: pr.number, title: String(pr.title ?? '').slice(0, 70), head, readySince: new Date(since).toISOString(), ageHours: Math.max(0, (nowMs - since) / HOUR) });
  }
  return rows.sort((a, b) => a.readySince.localeCompare(b.readySince));
}

/** PURE. Consecutive Quality-stamped head pairs of a PR: [{ pr, from, to }] (oldest first). */
export function restampPairs(pr, stamps) {
  const mine = stamps.filter((s) => s.pr === pr.number).sort((a, b) => a.at - b.at);
  return mine.slice(1).map((s, i) => ({ pr: pr.number, from: mine[i].head, to: s.head }));
}

// ---- the impure edge --------------------------------------------------------------------------------------------------------------------------------------------------
const QUERY = `query($q:String!,$cursor:String){search(query:$q,type:ISSUE,first:25,after:$cursor){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{
  number title state isDraft createdAt mergedAt headRefOid
  reviews(first:100){nodes{state submittedAt body commit{oid}}}
  commits(first:100){nodes{commit{oid committedDate parents(first:2){totalCount}}}}
  timelineItems(first:50,itemTypes:[READY_FOR_REVIEW_EVENT,CONVERT_TO_DRAFT_EVENT]){nodes{__typename ... on ReadyForReviewEvent{createdAt} ... on ConvertToDraftEvent{createdAt}}}}}}}`;

export function fetchPrs(repo, since, ghText = (a) => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 1 << 28 })) {
  const prs = []; let cursor = null;
  for (let page = 0; page < 20; page++) {
    const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=repo:${repo} is:pr updated:>=${since}`];
    if (cursor) args.push('-f', `cursor=${cursor}`);
    const r = JSON.parse(ghText(args)).data.search;
    for (const n of r.nodes) {
      if (!n?.number) continue;
      prs.push({
        number: n.number, title: n.title, state: n.state, isDraft: n.isDraft, createdAt: n.createdAt, mergedAt: n.mergedAt, headRefOid: n.headRefOid,
        reviews: (n.reviews?.nodes ?? []).map((x) => ({ state: x.state, submittedAt: x.submittedAt, body: x.body, commit: x.commit?.oid ?? null })),
        commits: (n.commits?.nodes ?? []).map((x) => ({ oid: x.commit.oid, committedDate: x.commit.committedDate, parents: x.commit.parents?.totalCount ?? null })),
        draftEvents: (n.timelineItems?.nodes ?? []).filter((x) => x.createdAt).map((x) => ({ at: x.createdAt, type: x.__typename === 'ConvertToDraftEvent' ? 'convert' : 'ready' })),
      });
    }
    if (!r.pageInfo.hasNextPage) break;
    cursor = r.pageInfo.endCursor;
  }
  return prs;
}

async function avoidedRestamps(repo, prs, stamps, ghText) {
  let mod;
  try { mod = await import('./approval-carry-over.mjs'); } catch { return { available: false, count: null, pairs: [] }; }
  const pairs = []; let count = 0;
  for (const pr of prs) {
    const list = (pr.commits ?? []).map((c) => c.oid);
    if (!list.length || (pr.commits ?? []).some((c) => c.parents == null)) continue;
    const mergeShas = pr.commits.filter((c) => c.parents > 1).map((c) => c.oid);
    for (const p of restampPairs(pr, stamps)) {
      let ok = false; let reason = '';
      try {
        const d = mod.classifyDelta({ compare: mod.compareViaGh(repo, p.from, p.to, ghText), base: p.from, head: p.to, prCommits: list.slice(0, list.indexOf(p.to) + 1), mergeShas });
        ok = d.ok; reason = d.reason ?? '';
      } catch (e) { reason = String(e.message ?? e).split('\n')[0]; }
      if (ok) count += 1;
      pairs.push({ ...p, avoided: ok, reason });
    }
  }
  return { available: true, count, pairs };
}

const f1 = (x) => (x == null ? '-' : x.toFixed(1));

/** PURE. The markdown report. */
export function renderReport({ repo, generatedAt, cutoff, summary, first, queue, restamps, prCount, stampCount, excluded = {} }) {
  const L = [];
  L.push(`# Quality wait report (t/2072, D-153): ${repo}, generated ${generatedAt}`);
  const ex = excluded;
  const exTotal = (ex.other_role ?? 0) + (ex.not_approved ?? 0) + (ex.draft ?? 0) + (ex.no_commit_time ?? 0) + (ex.duplicate_head ?? 0);
  L.push(`${prCount} PRs read, ${stampCount} Quality stamps counted (first APPROVED review per head whose body starts "Approved (Quality"). Wait in hours from the reviewed head's commit time or the PR's ready time to Quality's stamp. Cutoff BEFORE/AFTER: ${cutoff}.`);
  L.push(`EXCLUDED ${exTotal} review(s): ${ex.other_role ?? 0} approvals by another role (TL, Security, Design... share the one reviewer-App login), ${ex.not_approved ?? 0} not APPROVED (comments, changes requested, dismissed), ${ex.draft ?? 0} given while the PR was a draft, ${ex.no_commit_time ?? 0} whose commit time is unknown, ${ex.duplicate_head ?? 0} repeat stamps on a head already counted.`);
  L.push(`AFTER the cutoff there are only ${summary.after.n} stamps: read that row as a hint, not a measurement.`, '');
  L.push('| Day (UTC) | stamps | median h | p90 h |', '|---|---|---|---|');
  for (const d of summary.days) L.push(`| ${d.day} | ${d.n} | ${f1(d.median)} | ${f1(d.p90)} |`);
  L.push('', '| Period | stamps | median h | p90 h |', '|---|---|---|---|');
  L.push(`| BEFORE ${cutoff} | ${summary.before.n} | ${f1(summary.before.median)} | ${f1(summary.before.p90)} |`);
  L.push(`| AFTER ${cutoff} | ${summary.after.n} | ${f1(summary.after.median)} | ${f1(summary.after.p90)} |`);
  L.push(`| ALL | ${summary.all.n} | ${f1(summary.all.median)} | ${f1(summary.all.p90)} |`, '');
  L.push('', '## First Quality stamp per PR (from PR creation or its first ready time): what a PR author waits', '', '| Period | PRs | median h | p90 h |', '|---|---|---|---|');
  const fb = stats((first ?? []).filter((x) => x.at < Date.parse(cutoff)).map((x) => x.waitHours)); const fa = stats((first ?? []).filter((x) => x.at >= Date.parse(cutoff)).map((x) => x.waitHours));
  L.push(`| BEFORE | ${fb.n} | ${f1(fb.median)} | ${f1(fb.p90)} |`, `| AFTER (${fa.n} PRs: a hint) | ${fa.n} | ${f1(fa.median)} | ${f1(fa.p90)} |`);
  L.push('', `## Queue: open, non-draft PRs whose head has no Quality stamp (${queue.length}, oldest first)`, '');
  if (queue.length) { L.push('| PR | ready/committed since | age h | head | title |', '|---|---|---|---|---|'); for (const q of queue) L.push(`| #${q.pr} | ${q.readySince} | ${f1(q.ageHours)} | ${q.head.slice(0, 9)} | ${q.title} |`); }
  L.push('', '## Re-stamps carry-over (t/2058) would have avoided', '');
  L.push(restamps.available ? `${restamps.count} of ${restamps.pairs.length} consecutive Quality-stamped head pairs were test-only, gate-free, ancestry-clean deltas.` : 'not available: approval-carry-over.mjs is not on this tree (t/2058 not merged).');
  for (const p of restamps.pairs.filter((x) => x.avoided)) L.push(`- #${p.pr}: ${p.from.slice(0, 9)} -> ${p.to.slice(0, 9)}`);
  L.push('', '## Caveats', '',
    '- committedDate is author-controlled and can predate the push (a rebase keeps the old date): a wait can be OVERSTATED.',
    '- The review request or ping is not in the API: the wait includes time before anyone asked Quality.',
    '- Quality may stamp as a PR comment on the data repos: not counted (those repos are not read).',
    '- A stamp can wait on the heavy-run lock queue, not on Quality\'s attention.',
    '- Heads Quality never stamped (superseded by a push) have no wait; "carried" stamps (merge-approval summary records) are not counted yet.');
  return L.join('\n');
}

async function main(argv) {
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const repo = arg('--repo', DEFAULT_REPO); const since = arg('--since', '2026-12-09'); const cutoff = arg('--cutoff', DEFAULT_CUTOFF);
  const ghText = (a) => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
  const prs = fetchPrs(repo, since, ghText);
  const all = prs.map((pr) => stampsOf(pr));
  const stamps = all.flatMap((x) => x.stamps);
  const excluded = all.reduce((a, x) => { for (const k of Object.keys(x.excluded)) a[k] = (a[k] ?? 0) + x.excluded[k]; return a; }, {});
  const first = firstStamps(prs);
  const now = Date.now();
  const summary = summarize(stamps, Date.parse(cutoff));
  const queue = queueOf(prs, now);
  const restamps = await avoidedRestamps(repo, prs, stamps, ghText);
  const generatedAt = new Date(now).toISOString();
  const md = renderReport({ repo, generatedAt, cutoff, summary, first, queue, restamps, prCount: prs.length, stampCount: stamps.length, excluded });
  console.log(md);
  if (!argv.includes('--no-write')) {
    const dir = arg('--out', path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'aitriad', 'quality-wait'));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${generatedAt.slice(0, 10)}.json`);
    fs.writeFileSync(file, JSON.stringify({ repo, generatedAt, cutoff, since, summary, first, excluded, queue, restamps, stamps }, null, 2));
    console.error(`wrote ${file}`);
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => { console.error(`quality-wait-report: ${e.message ?? e}`); process.exit(1); });
}
