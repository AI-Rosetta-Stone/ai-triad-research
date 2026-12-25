// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3162 (PI D-259, TL t/3038#1): give small changes time to be grouped. A one-ticket, under-400-line area train waits up to 2 hours before
// enqueue-pr arms it, so a second small ticket can join. Shared with pr-budget-report.mjs, which counts tickets and lines the same way.
// The rule is about cost, not safety: anything that cannot be read ALLOWS, with a WARN.

import { isDependabotAuthor } from './pr-budget.mjs';
import { isGeneratedPath, ticketTableFacts, trainArea } from './landing-vehicle.mjs';

export const SMALL_LINES = 400;                  // under this many changed lines is small; exactly 400 is not
export const SMALL_WAIT_MS = 2 * 3600_000;       // from the PR being opened; never refused for longer

/** PURE. A PR's tickets: its body's ticket table, else the t/<N> refs in its title and head branch. */
// t/3319 (TL ruling t/3319#2): a top-level bullet counts only when it STARTS with a ticket ref (`- **t/3314:**`), including a run joined
// there (`- **t/3196 + t/3303:**`). A ref later in the bullet, in prose, in a nested bullet, a code block or a comment does not count.
const LEADING_BULLET_RE = /^[-*+] +(?:\*\*|__|\[)?(t\/\d+(?!\d)(?:(?: *[+,&] *| +and +)t\/\d+(?!\d))*)/;
const bulletTickets = (body) => String(body ?? '')
  .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  .replace(/^ *(```|~~~)[\s\S]*?(?:^ *\1.*$|(?![\s\S]))/gm, '')
  .split(/\r?\n/)
  .flatMap((line) => LEADING_BULLET_RE.exec(line)?.[1].match(/t\/\d+/g) ?? []);

/** PURE. The tickets a PR carries: its ticket table; without one, those its title, branch name and leading bullets name. */
export function ticketsOf(pr) {
  const table = ticketTableFacts(pr.body).tickets;
  if (table.length) return table;
  const refs = new Set(bulletTickets(pr.body));
  for (const s of [pr.title, String(pr.headRefName ?? '').replace(/^(?:feat|fix|incident|devops|docs|ci)\/t(\d+)/, 't/$1')]) {
    for (const m of String(s ?? '').matchAll(/\bt\/(\d+)\b/g)) refs.add(`t/${m[1]}`);
  }
  return [...refs].sort();
}

/**
 * PURE. A PR's changed lines (additions + deletions) without generated files and lockfiles, or null when they cannot be told: no file list,
 * a count that is not an integer, or more files than were read whose read part is still under SMALL_LINES.
 */
export function changedLines(pr) {
  if (!Array.isArray(pr.files)) return null;
  let total = 0;
  for (const f of pr.files) {
    if (!Number.isInteger(f?.additions) || !Number.isInteger(f?.deletions)) return null;
    if (!isGeneratedPath(f.path)) total += f.additions + f.deletions;
  }
  const cut = !Number.isInteger(pr.changedFiles) || pr.changedFiles > pr.files.length;
  return cut && total < SMALL_LINES ? null : total;
}

/** PURE. The `Urgency: <why>` line of a PR body, or null. The template's own `<why>` names no reason. */
export function urgencyReason(body) {
  const why = /^[ \t]*Urgency:[ \t]*(\S.*)$/m.exec(String(body ?? ''))?.[1].trim();
  return why && why !== '<why>' ? why : null;
}

const eastern = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(new Date(ms));

/**
 * The PR's changed files with their counts, over REST, and the PR's own `changed_files` count. The files endpoint can return fewer files
 * than the PR changed (it is capped), so the count comes from the PR, not the list: changedLines then treats a short list as cut.
 * Throws when either cannot be read.
 */
export function readFileCounts(repo, prNumber, ghFn) {
  const out = ghFn(['api', '--paginate', `repos/${repo}/pulls/${prNumber}/files?per_page=100`, '--jq', '.[] | [.filename, .additions, .deletions] | @json']);
  const files = String(out).split('\n').filter((l) => l.trim()).map((l) => { const [path, additions, deletions] = JSON.parse(l); return { path, additions, deletions }; });
  if (!files.length) throw new Error('the file list is empty');
  const changedFiles = Number(String(ghFn(['api', `repos/${repo}/pulls/${prNumber}`, '--jq', '.changed_files'])).trim() || NaN);
  if (!Number.isInteger(changedFiles)) throw new Error('the changed-file count was not returned');
  return { files, changedFiles };
}

/**
 * Whether the PR was ever in the merge queue: a queued PR that got ejected is never held again. Throws when it cannot be read.
 * Decided from the returned NODES: on this connection `totalCount` counts every timeline item and ignores `itemTypes`.
 */
export function readWasQueued(repo, prNumber, ghFn) {
  const [owner, name] = repo.split('/');
  const query = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){timelineItems(itemTypes:[ADDED_TO_MERGE_QUEUE_EVENT],first:1){nodes{__typename}}}}}';
  const nodes = JSON.parse(ghFn(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${prNumber}`]))?.data?.repository?.pullRequest?.timelineItems?.nodes;
  if (!Array.isArray(nodes) || nodes.some((x) => x?.__typename !== 'AddedToMergeQueueEvent')) throw new Error('the merge-queue history was not returned');
  return nodes.length > 0;
}

/**
 * Whether this enqueue must wait. `pr` is the vehicle check's read ({ headRefName, title, body, author, createdAt }). The two reads are made
 * only when everything already known says "one small-looking ticket, young train". Returns { hold, warns, logs, until? (ms), lines? }.
 */
export function smallTrainWait({ pr, nowMs, readFiles, wasQueued }) {
  const warns = []; const logs = [];
  const allow = (why) => { if (why) warns.push(`the small-change wait was not applied: ${why}`); return { hold: false, warns, logs }; };
  if (!pr || typeof pr.headRefName !== 'string') return allow('the PR\'s branch could not be read');
  const area = trainArea(pr.headRefName);
  if (!area || area === 'security' || isDependabotAuthor(pr.author)) return allow();
  const opened = Date.parse(pr.createdAt);
  if (!Number.isFinite(opened)) return allow('its age could not be read');
  const until = opened + SMALL_WAIT_MS;
  if (nowMs >= until) return allow();
  const tickets = ticketsOf(pr);
  if (tickets.length === 0) return allow('its ticket count could not be read');
  if (tickets.length >= 2) return allow();
  const urgent = urgencyReason(pr.body);
  if (urgent) { logs.push(`small-change wait lifted by the PR's Urgency line: ${urgent}`); return allow(); }
  let lines = null;
  try { lines = changedLines(readFiles()); } catch (e) { return allow(`its size could not be read (${String(e?.message ?? e).split('\n')[0]})`); }
  if (lines === null) return allow('its size could not be read');
  if (lines >= SMALL_LINES) return allow();
  try { if (wasQueued()) return allow(); } catch (e) { return allow(`its merge-queue history could not be read (${String(e?.message ?? e).split('\n')[0]})`); }
  return { hold: true, warns, logs, until, untilText: eastern(until), lines, ticket: tickets[0] };
}
