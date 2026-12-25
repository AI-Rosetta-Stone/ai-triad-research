// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3162 (PI D-259, TL t/3038#1): give small changes time to be grouped. A one-ticket, under-400-line area train waits up to 2 hours before
// enqueue-pr arms it, so a second small ticket can join. Shared with pr-budget-report.mjs, which counts tickets and lines the same way.
// The rule is about cost, not safety: anything that cannot be read ALLOWS, with a WARN.

import { isDependabotAuthor } from './pr-budget.mjs';
import { isGeneratedPath, ticketTableFacts, trainArea } from './landing-vehicle.mjs';

export const SMALL_LINES = 400;                  // under this many changed lines is small; exactly 400 is not
export const SMALL_WAIT_MS = 2 * 3600_000;       // from the PR being opened; never refused for longer

// t/3319 (TL ruling t/3319#2): a top-level bullet counts only when it STARTS with a ticket ref (`- **t/3314:**`), including a run joined
// there (`- **t/3196 + t/3303:**`). A ref later in the bullet, in prose or in a nested bullet does not count. Tables and bullets are read
// only from the VISIBLE body: a sample inside a code block or a comment counts for nothing.
// Markdown scope: "top-level" is indented at most 3 spaces and not inside an earlier item (at or past its text column); a code fence closes
// only on the same character, at least as long as it opened, with nothing after it.
const REF = 't\\/\\d+(?![0-9A-Za-z]|[-_.][0-9A-Za-z])'; // `t/3314suffix` and `t/3314-x` are not ticket refs; `t/3314#2` (a comment) is
const MARK = '(?:\\*\\*|__|\\[|`)*'; // bold, link and code marks around a ref
const LEADING_REFS_RE = new RegExp(`^${MARK}(${REF}(?:\`?(?: *[+,&] *| +and +)\`?${REF})*)`);
const LIST_ITEM_RE = /^( *)([-*+]|\d{1,9}[.)])(?: +|$)/;
const FENCE_RE = /^( *)(?:(?:[-*+]|\d{1,9}[.)]) +)?(`{3,}(?=[^`]*$)|~{3,})/;

/**
 * One line without its HTML comments, and whether one is left open. Read left to right: whichever starts first, an inline code span or a
 * `<!--`, wins. A `<!--` inside a span opens nothing; inside a comment a backtick is just text, so the next `-->` closes it.
 */
function stripComments(line) {
  let kept = '';
  let rest = line;
  for (let m = /<!--|(`+)[^`]*\1/.exec(rest); m; m = /<!--|(`+)[^`]*\1/.exec(rest)) {
    const comment = m[0] === '<!--';
    kept += rest.slice(0, comment ? m.index : m.index + m[0].length);
    const end = comment ? rest.indexOf('-->', m.index + 4) : -1;
    if (comment && end < 0) return { line: kept, open: true };
    rest = rest.slice(comment ? end + 3 : m.index + m[0].length);
  }
  return { line: kept + rest, open: false };
}

/** The body without its fenced and indented code and its comments (each such line left empty), and the refs that lead a top-level bullet. */
function readBody(body) {
  const visible = [];
  const refs = [];
  let column = null; // the text column of the current top-level list item; a bullet indented to it or past it is nested
  let fence = null;
  let comment = false;
  let blank = false;
  let code = false;
  for (let line of String(body ?? '').split(/\r?\n/)) {
    if (fence) {
      const close = /^ *(`{3,}|~{3,}) *$/.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = null;
      visible.push('');
      continue;
    }
    if (comment) {
      const end = line.indexOf('-->');
      if (end < 0) { visible.push(''); continue; }
      comment = false;
      line = line.slice(end + 3);
    }
    const open = FENCE_RE.exec(line);
    if (open && open[1].length <= (column ?? 0) + 3) { fence = open[2]; visible.push(''); continue; }
    ({ line, open: comment } = stripComments(line)); // after fences: a `<!--` inside a fence opens nothing
    if (!line.trim()) { blank = true; visible.push(''); continue; }
    code = (blank || code) && line.length - line.trimStart().length >= (column ?? 0) + 4;
    if (code) { visible.push(''); continue; }
    visible.push(line);
    const item = LIST_ITEM_RE.exec(line);
    if (item && item[1].length <= 3 && (column === null || item[1].length < column)) {
      column = item[0].length;
      if (!/\d/.test(item[2])) refs.push(...(LEADING_REFS_RE.exec(line.slice(column))?.[1].match(/t\/\d+/g) ?? []));
    } else if (!item && (/^#/.test(line) || (blank && !/^ /.test(line)))) column = null; // a heading or a new paragraph ends the list
    blank = false;
  }
  return { text: visible.join('\n'), bulletRefs: refs };
}

/** PURE. The tickets a PR carries: its visible ticket table; without one, those its title, branch name and leading bullets name. */
export function ticketsOf(pr) {
  const { text, bulletRefs } = readBody(pr.body);
  const table = ticketTableFacts(text).tickets;
  if (table.length) return table;
  const refs = new Set(bulletRefs);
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
