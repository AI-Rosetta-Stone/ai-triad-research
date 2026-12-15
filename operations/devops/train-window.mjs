// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1139, t/1149 (TL): the pre-close window for area trains, shared by the T1 and T0 enqueue sweeps.
// t/2057: NOT for a train whose merge-approval check run is success at its head: that one may enqueue at any time (approvedAtHeadFromContexts).
// An area train (train/<area>-YYYYMMDD[x], not train/security) collects tickets all window and is enqueued by a sweep only in the 60 minutes
// before each close: 00:00-01:00 and 12:00-13:00 America/New_York, computed with the zone's own rules (closeWindow), so a DST change moves
// nothing by hand. Not affected: feat/, incident/, train/security, docs/weekly, `no-auto-enqueue` (its own skip) and a person or agent
// enqueuing pinned with enqueue-pr.mjs (an explicit urgent landing).
//
// Callers apply it as the LAST gate, after every other check has passed, so a window skip means "eligible but for the window", and the missed-window
// WARN below is true: the sweep is on a cron, and an approved train that turns eligible just after a close waits about 12 hours for the next one.

import { CLOSE_TZ, MERGE_APPROVAL_APP_ID, closeWindow, mergeApprovalSuccessAtHead, trainArea } from './landing-vehicle.mjs';

export const TRAIN_WINDOW_MS = 60 * 60 * 1000;
/** A window skip within this long after a close is reported as a MISSED window (WARN): the sweep ran late, or the approval came just too late. */
export const MISSED_WINDOW_GRACE_MS = 30 * 60 * 1000;

export const clock = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: CLOSE_TZ, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(new Date(ms)).replace(',', '');

/**
 * PURE. The skip reason for an area-train PR outside the pre-close window, or null (in the window, or not an area train). Within
 * MISSED_WINDOW_GRACE_MS after a close the reason starts with `WARN:` and says the window just closed, so a late sweep is visible.
 */
/**
 * PURE (t/2057). True when the PR's merge-approval check run at its head is COMPLETED/SUCCESS in the sweep's GraphQL contexts (the contexts are read from the head commit's rollup). The NEWEST run of that
 * name decides (startedAt). The run must be posted by the merge-approval App (checkSuite.app.databaseId, the same pin as landing-vehicle.mjs mergeApprovalSuccessAtHead), so a same-named run from another app lifts nothing; enqueuePR then re-reads the run with the pinned head before anything is enqueued.
 */
export function approvedAtHeadFromContexts(contexts) {
  const runs = (contexts ?? []).filter((c) => c && c.name === 'merge-approval' && c.checkSuite?.app?.databaseId === MERGE_APPROVAL_APP_ID);   // posted by the merge-approval App: a same-named run from any other poster does not count
  if (!runs.length) return false;
  // a run with no readable startedAt (a QUEUED re-run: GraphQL gives null until it starts) counts as the NEWEST, so it outranks an earlier success (fail closed, Quality p/262#191)
  const stamp = (c) => { const t = Date.parse(c.startedAt ?? ''); return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY; };
  const newest = runs.reduce((a, b) => (stamp(b) >= stamp(a) && !(stamp(a) === Number.POSITIVE_INFINITY && stamp(b) !== Number.POSITIVE_INFINITY) ? b : a));
  return newest.status === 'COMPLETED' && newest.conclusion === 'SUCCESS';
}

/**
 * PURE (t/2259). The t/2057 lift from the merge-approval check runs read over REST at the PR's head (`pr.mergeApprovalRuns`, set by the sweeps' listOpenPRs: the REST check-runs objects, or null when they could not be read).
 * Under the sweep's own App installation token GraphQL returns `checkSuite.app = null` for the run, so approvedAtHeadFromContexts never lifts there; REST gives app.id 5912670 under the same token. The poster pin is NOT loosened:
 * mergeApprovalSuccessAtHead requires the run's app.id to be the merge-approval App, the newest run of the name to be completed/success, the exact head, and fails closed on anything unreadable.
 */
export function approvedAtHeadFromRest(pr) {
  return mergeApprovalSuccessAtHead(pr?.mergeApprovalRuns, pr?.headRefOid);
}

/**
 * PURE (t/2259, TL p/9#1928). The one-line diagnostic the sweeps log per area-train PR per run: `lift-diag #N graphql.app=<id|null> rest.app=<id|null|unreadable> lift=<true|false>`. graphql.app is the poster the newest
 * merge-approval context shows over GraphQL, rest.app the poster of the newest REST run at the head, lift the boolean trainWindowSkipReason uses. No token or secret is ever in it. null for a PR that is not an area train.
 */
export function liftDiagLine(pr) {
  const area = trainArea(pr?.headRefName);
  if (!area || area === 'security') return null;
  const stamp = (c) => { const t = Date.parse(c?.startedAt ?? ''); return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY; };
  const ctx = (pr.contexts ?? []).filter((c) => c && c.name === 'merge-approval');
  const gql = ctx.length ? ctx.reduce((a, b) => (stamp(b) >= stamp(a) ? b : a)) : null;
  const graphqlApp = gql?.checkSuite?.app?.databaseId ?? null;
  let restApp = 'unreadable';
  if (Array.isArray(pr.mergeApprovalRuns)) {
    const mine = pr.mergeApprovalRuns.filter((c) => c && c.name === 'merge-approval' && c.head_sha === pr.headRefOid);
    restApp = mine.length ? (mine.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a)).app?.id ?? null) : null;
  }
  const lift = approvedAtHeadFromContexts(pr.contexts) || approvedAtHeadFromRest(pr);
  return `lift-diag #${pr.number} graphql.app=${graphqlApp} rest.app=${restApp} lift=${lift}`;
}

export function trainWindowSkipReason(pr, nowMs) {
  const area = trainArea(pr.headRefName);
  if (!area || area === 'security') return null;
  // t/2057 (TL p/9#1692): a train with ALL its required approvals at the head (its merge-approval check is success) may be enqueued at any time; the pre-close window only holds back an unapproved one.
  if (approvedAtHeadFromContexts(pr.contexts) || approvedAtHeadFromRest(pr)) return null;
  const w = closeWindow(nowMs);
  const opens = w.endMs - TRAIN_WINDOW_MS;
  if (nowMs >= opens) return null;
  const base = `area train ${pr.headRefName} lands only in the 60 minutes before a close (00:00-01:00 and 12:00-13:00 America/New_York, t/1139); it is ${clock(nowMs)} now, the next window opens ${clock(opens)}. ` +
    'Add your next ticket to this train; enqueue it pinned with enqueue-pr.mjs if it must land now.';
  const sinceClose = nowMs - w.startMs;
  if (sinceClose >= 0 && sinceClose <= MISSED_WINDOW_GRACE_MS) {
    return `WARN: ${pr.headRefName} is otherwise ready but the window closed ${Math.round(sinceClose / 60000)} minute(s) ago (${clock(w.startMs)}): the sweep ran late or the approval came just after it, so it waits for the next window (about ${Math.round((opens - nowMs) / 3600000)} h). ${base}`;
  }
  return base;
}
