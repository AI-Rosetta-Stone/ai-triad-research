// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/656 (t/655, PI 2026-11-25): enqueue-pr checks the LANDING VEHICLE instead of a daily PR count.
// The 20/day cap (t/564) throttled a stream of small PRs instead of making PRs bigger, so it is
// gone from the enqueue path; the count lives on as a monitor (pr-budget-report.mjs).
//
// A non-Dependabot PR is enqueued only when its head branch is one of:
//   train      train/<area>-YYYYMMDD[x], area in TRAIN_AREAS; or docs/weekly-YYYY-WW
//   feature    feat/t<N>-<slug>, and only when the PR body's ticket table names 3+ tickets or
//              2+ owners (otherwise: "land it on your area train")
//   incident   incident/t<N>-<slug>, and only when t/<N> is a ticket titled INCIDENT that is still
//              open, or a Tech Lead/Security `budget-exempt:` review at the head is named with
//              --budget-exempt-review (the flag is accepted for incident PRs only)
//   automated  docker/base-repin-* (check-base-pin-drift.yml, which opens a PR only when a runtime
//              CVE is fixed; TL p/9#628). Nothing else automated is exempt.
// Grandfather (TL p/9#628): a PR created before CUTOVER_ISO is allowed until GRANDFATHER_UNTIL_ISO
// with a WARN naming the train it should have used, then refused like any other.
// Anything else is refused with a message naming the area trains. Every read fails closed.
//
// Pure core: classifyBranch, readBody, ticketTableFacts, vehicleVerdict, vehicleOkLine, vehicleRefusalMessage.
// Impure: checkLandingVehicle (gh and the ticket reader injectable).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exemptionVerdict, exemptLogLine, fetchExemptReview, gh as ghDefault, isDependabotAuthor, readPrFacts } from './pr-budget.mjs';
import { assertLoopback, DEFAULT_DAEMON, makeAppRun } from './pr-budget-notify.mjs';

// research (TL p/9#1605, t/1917): research/** (Comp-Linguist's scripts and analyses), owner Comp-Linguist.
export const TRAIN_AREAS = Object.freeze(['devops', 'server', 'renderer', 'debate', 'powershell', 'security', 'config', 'lib', 'refactor', 'research']);   // refactor (TL p/9#1389): behaviour-preserving refactors across owners' files (t/1036), owner RefactorerComplex. lib (TL p/9#1384): lib/**, owner Shared Lib. config (t/1215, TL p/7#446, p/9#1328): ai-models.json and the model-registry gate; owner AI Rosetta Stone
export const TRAIN_RE = new RegExp(`^train\\/(${TRAIN_AREAS.join('|')})-\\d{8}[a-z]?$`);
export const WEEKLY_RE = /^docs\/weekly-\d{4}-\d{2}$/;
export const FEATURE_RE = /^feat\/t(\d+)-[a-z0-9][a-z0-9-]*$/;
export const INCIDENT_RE = /^incident\/t(\d+)-[a-z0-9][a-z0-9-]*$/;
export const AUTOMATED_RE = /^docker\/base-repin-[A-Za-z0-9._-]+$/;
export const FEATURE_MIN_TICKETS = 3;
export const FEATURE_MIN_OWNERS = 2;
export const CUTOVER_ISO = '2026-11-25T20:00:00Z';
export const GRANDFATHER_UNTIL_ISO = '2026-11-27T20:00:00Z'; // CUTOVER + 48 h (TL p/9#628)
export const ALLOW_REASONS = Object.freeze(['dependabot', 'train', 'feature', 'incident', 'incident_exempt', 'automated', 'grandfathered']);
/** Refusals that mean "land it on the right vehicle": the sweeps log them as skips, never as failures. */
export const ROUTE_REASONS = Object.freeze(['not_a_vehicle', 'feature_too_small', 'incident_not_open', 'second_train_in_window']);
export const REFUSAL_REASONS = Object.freeze([...ROUTE_REASONS, 'vehicle_read_failed', 'budget_exempt_invalid', 'budget_exempt_not_incident']);

const TRAIN_LIST = `${TRAIN_AREAS.map((a) => `train/${a}-YYYYMMDD`).join(', ')}, or docs/weekly-YYYY-WW`;

/** PURE. { kind, ticket? } for a head branch: train | feature | incident | automated | none. */
export function classifyBranch(branch) {
  const b = String(branch ?? '');
  if (TRAIN_RE.test(b) || WEEKLY_RE.test(b)) return { kind: 'train' };
  let m = FEATURE_RE.exec(b);
  if (m) return { kind: 'feature', ticket: `t/${m[1]}` };
  m = INCIDENT_RE.exec(b);
  if (m) return { kind: 'incident', ticket: `t/${m[1]}` };
  if (AUTOMATED_RE.test(b)) return { kind: 'automated' };
  return { kind: 'none' };
}

// The VISIBLE body (t/3319, t/3321): a ticket table or bullet inside a code block or a comment is a sample and counts for nothing.
// Markdown scope: "top-level" is indented at most 3 spaces and not inside an earlier item (at or past its text column); a code fence closes
// only on the same character, at least as long as it opened, with nothing after it. Tabs reach the next column that is a multiple of 4
// (t/3321#7). Containers are every list level, not just the top one (t/3321#13). HTML blocks are hidden: `<pre>`, `<script>`, `<style>` and
// `<textarea>` up to their closing tag, other block tags up to the next blank line.
// Limits, deliberate: a tag later in a line opens no block; a block quote's lines start with `>`, so they are never table rows; an unindented
// line does not end a list item's open fence (that hides more: a refusal, not a false pass).
const REF = 't\\/\\d+(?![0-9A-Za-z]|[-_.][0-9A-Za-z])'; // `t/3314suffix` and `t/3314-x` are not ticket refs; `t/3314#2` (a comment) is
const MARK = '(?:\\*\\*|__|\\[|`)*'; // bold, link and code marks around a ref
const LEADING_REFS_RE = new RegExp(`^${MARK}(${REF}(?:\`?(?: *[+,&] *| +and +)\`?${REF})*)`);
const LIST_ITEM_RE = /^( *)([-*+]|\d{1,9}[.)])(?: +|$)/;
const FENCE_RE = /^( *)(?:(?:[-*+]|\d{1,9}[.)]) +)*(`{3,}(?=[^`]*$)|~{3,})/;

const RAW_HTML_RE = /^( *)(?:(?:[-*+]|\d{1,9}[.)]) +)*<(pre|script|style|textarea)(?=[ >]|$)/i;
// The other HTML blocks end at a blank line: a known block tag, or (only after a boundary) a line that is one whole tag.
const BLOCK_HTML_RE = /^( *)(?:(?:[-*+]|\d{1,9}[.)]) +)*<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \/>]|$)/i;
const LONE_TAG_RE = /^( *)<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?> *$/i;
// After a heading, a thematic break, a setext underline or a table row, indented code may start with no blank line.
const BOUNDARY_RE = /^ {0,3}(?:#{1,6}(?: |$)|([-_*])(?: *\1){2,} *$|=+ *$|-+ *$|\|)/;

const BLANK = ''.padEnd(1, ' '); // `html` while a block that ends at a blank line is open

/** What follows the first `</tag>` on the line, or null when the line does not close the block. */
function afterClose(line, tag) {
  const at = line.toLowerCase().indexOf(`</${tag}>`);
  return at < 0 ? null : line.slice(at + tag.length + 3);
}

function expandTabs(line) {
  let out = '';
  for (const c of line) out += c === '\t' ? ' '.repeat(4 - (out.length % 4)) : c;
  return out;
}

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

/** PURE. The body without its fenced and indented code and its comments (each such line left empty), and the refs that lead a top-level bullet. */
export function readBody(body) {
  const visible = [];
  const refs = [];
  let column = null; // the text column of the current top-level list item; a bullet indented to it or past it is nested
  let items = []; // the text column of each list item that may still be open, outermost first
  // The column of the innermost list item a line indented this far is inside, or 0.
  const inside = (indent) => items.reduce((deepest, c) => (c <= indent && c > deepest ? c : deepest), 0);
  let fence = null;
  let fenceIn = 0; // the text column of the container the open fence is in
  let comment = false;
  let blank = true; // at the start, after a blank line or a block's end: indented code may start here
  let code = false;
  let html = null; // the raw HTML tag whose block is open
  for (let line of String(body ?? '').split(/\r?\n/)) {
    line = expandTabs(line);
    if (html === BLANK) {
      if (!line.trim()) { html = null; blank = true; }
      visible.push('');
      continue;
    }
    if (html) {
      const after = afterClose(line, html);
      // a `<!--` left open after the closing tag still hides what follows
      if (after !== null) { html = null; blank = true; comment = stripComments(after).open; }
      visible.push('');
      continue;
    }
    if (fence) {
      // Indented 4 or more past its container, a marker is content and closes nothing (t/3321#11).
      const [, indent, close] = /^( *)(`{3,}|~{3,}) *$/.exec(line) ?? [];
      if (close && indent.length <= fenceIn + 3 && close[0] === fence[0] && close.length >= fence.length) { fence = null; blank = true; }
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
    if (open && open[1].length <= inside(open[1].length) + 3) {
      fence = open[2];
      const marker = open[0].length - fence.length; // past the indentation and any list markers
      fenceIn = marker > open[1].length ? marker : inside(marker);
      if (marker > open[1].length) items.push(marker);
      visible.push('');
      continue;
    }
    // Before comments: a `<!--` inside a raw block ends with the block, it does not run past the closing tag (t/3321#9).
    const raw = RAW_HTML_RE.exec(line);
    if (raw && raw[1].length <= inside(raw[1].length) + 3) {
      const tag = raw[2].toLowerCase();
      const after = afterClose(line, tag);
      if (after === null) html = tag;
      else comment = stripComments(after).open;
      visible.push('');
      continue;
    }
    const block = BLOCK_HTML_RE.exec(line) ?? (blank ? LONE_TAG_RE.exec(line) : null);
    if (block && block[1].length <= inside(block[1].length) + 3) { html = BLANK; visible.push(''); continue; }
    ({ line, open: comment } = stripComments(line)); // after fences: a `<!--` inside a fence opens nothing
    if (!line.trim()) { blank = true; visible.push(''); continue; }
    const indent = line.length - line.trimStart().length;
    code = (blank || code) && indent >= inside(indent) + 4;
    if (code) { visible.push(''); continue; }
    visible.push(line);
    const item = LIST_ITEM_RE.exec(line);
    if (item) items = [...items.filter((c) => c <= item[1].length), item[0].length];
    else if (blank) items = items.filter((c) => c <= indent); // a new paragraph ends the deeper items
    if (item && item[1].length <= 3 && (column === null || item[1].length < column)) {
      column = item[0].length;
      if (!/\d/.test(item[2])) refs.push(...(LEADING_REFS_RE.exec(line.slice(column))?.[1].match(/t\/\d+/g) ?? []));
    } else if (!item && (/^#/.test(line) || (blank && !/^ /.test(line)))) { column = null; items = []; } // a heading or a new paragraph ends the list
    blank = BOUNDARY_RE.test(line);
  }
  return { text: visible.join('\n'), bulletRefs: refs };
}

const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isSeparator = (cells) => cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));

/** A ticket-table header cell: "Ticket" or "Tickets" (also "Ticket(s)"), ignoring bold and code marks. */
const isTicketHeader = (h) => /^tickets?(\(s\))?$/i.test(h.replace(/[*`]/g, '').replace(/\s+/g, ''));

/**
 * PURE. The PR body's ticket table: every `t/<N>` reference in a row of a markdown table whose header
 * has a Ticket column (distinct tickets), and the distinct values of a column headed Owner/Author
 * (distinct owners). t/2886#3 (TL, from AI Rosetta Stone, p/7#1152): ONLY the per-ticket table counts
 * tickets. Another table in the body (the Behaviour to test table of t/2887, whose Source cells name
 * tickets and rulings) never adds to the count that decides whether a PR is a feature PR (3+ tickets).
 * Returns { tickets: string[], owners: string[] }.
 */
export function ticketTableFacts(body) {
  const tickets = new Set();
  const owners = new Set();
  const lines = readBody(body).text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\|/.test(lines[i])) continue;
    // A table: a header row followed by a separator row.
    const header = splitRow(lines[i]);
    if (i + 1 >= lines.length || !isSeparator(splitRow(lines[i + 1]))) continue;
    const ownerCol = header.findIndex((h) => /^(owner|author)s?$/i.test(h.replace(/\*/g, '')));
    const isTicketTable = header.some(isTicketHeader);
    let j = i + 2;
    for (; j < lines.length && /^\s*\|/.test(lines[j]); j++) {
      const cells = splitRow(lines[j]);
      if (isTicketTable) for (const c of cells) for (const t of c.matchAll(/\bt\/(\d+)\b/g)) tickets.add(`t/${t[1]}`);
      if (ownerCol >= 0 && cells[ownerCol]) owners.add(cells[ownerCol].replace(/[`*]/g, '').trim().toLowerCase());
    }
    i = j - 1;
  }
  owners.delete('');
  return { tickets: [...tickets].sort(), owners: [...owners].sort() };
}

// ── t/2886, t/2916: two WARN-ONLY signals for train and feature PRs (TL t/2884: fewer review rounds) ──────────────────────────────
// Neither can fail a check or refuse an enqueue: they return facts, and check-pr-vehicle.mjs prints them as GitHub `::warning` annotations.

/** The ticket ids (`t/<N>`, distinct, in order of appearance) a commit headline names. */
export const ticketIdsIn = (text) => [...new Set([...String(text ?? '').matchAll(/\bt\/(\d+)\b/g)].map((m) => `t/${m[1]}`))];

/**
 * PURE. The train-freeze signal (t/2886#1): ticket ids that first appear in a commit headline committed AFTER the PR's first review.
 * `commits`: [{ sha, headline, committerDate, authorDate? }]. LIMITS (Lead t/2916#3, all accepted for a warn-only signal): (1) the time is the commit's own COMMITTER
 * date, not the time it was pushed, and a cherry-pick, rebase or amend resets it: a rewritten commit counts as "after", so a recut branch (like #8191's) reports every
 * ticket it names; (2) `reviews`: [{ state, submittedAt }]; the first review is the earliest SUBMITTED one of ANY reviewer and ANY state, including the review bot's
 * (a pending review has no time and is ignored), so a bot review that arrives before a human one is the clock; (3) only commit HEADLINES are read, so a ticket named
 * only in a body or a file is not seen; (4) the commit list API stops at 250 commits (check-pr-vehicle.mjs does not use a list that long).
 * Returns { ok:false, reason } when the data cannot be trusted (not lists, a commit without a usable date), else
 * { ok:true, firstReviewAt: ISO|null, newTickets: [{ ticket, sha, headline, committerDate }] } (firstReviewAt null: no review yet, nothing to warn about).
 */
export function newTicketsAfterFirstReview({ commits, reviews } = {}) {
  if (!Array.isArray(commits) || !Array.isArray(reviews)) return { ok: false, reason: 'the commit or review list is not a list' };
  const dated = [];
  for (const c of commits) {
    const ms = Date.parse(c?.committerDate ?? c?.authorDate);
    if (!Number.isFinite(ms)) return { ok: false, reason: `commit ${String(c?.sha ?? '?').slice(0, 9)} has no usable date` };
    dated.push({ ...c, ms });
  }
  const times = reviews.filter((r) => r && r.state !== 'PENDING' && r.submittedAt).map((r) => Date.parse(r.submittedAt));
  if (times.some((t) => !Number.isFinite(t))) return { ok: false, reason: 'a review has an unreadable submitted time' };
  if (!times.length) return { ok: true, firstReviewAt: null, newTickets: [] };
  const first = Math.min(...times);
  dated.sort((a, b) => a.ms - b.ms);
  const seen = new Set();
  for (const c of dated) if (c.ms <= first) for (const id of ticketIdsIn(c.headline)) seen.add(id);
  const newTickets = [];
  for (const c of dated) {
    if (c.ms <= first) continue;
    for (const id of ticketIdsIn(c.headline)) {
      if (seen.has(id)) continue;
      seen.add(id);
      newTickets.push({ ticket: id, sha: c.sha, headline: String(c.headline ?? ''), committerDate: c.committerDate ?? c.authorDate });
    }
  }
  return { ok: true, firstReviewAt: new Date(first).toISOString(), newTickets };
}

export const SLICE_LINE_CAP = 400;
/** The GitHub pull-request files API lists at most this many files; a list this long is treated as possibly cut. */
export const PR_FILES_API_LIMIT = 3000;
// Test material as this repo actually names it (survey of `git ls-files`, 2026-12-22; Lead t/2916#3 and #6). Two kinds of rule:
//  (1) FILE NAMES, which hold anywhere: *.test.* (2,783 files), *.Tests.ps1 (703), test_*.py (29), *.smoke.*, *_test.*, *-test.*, *.fixture.*, *.snap and *mutation-packet.json.
//  (2) DIRECTORY names that say what they hold, which hold everywhere EXCEPT under docs/ (a docs/ tree is documentation and design, never test material): test, tests,
//      __tests__ (1,178 files), __mocks__, __fixtures__, __snapshots__, test-support, test-baselines, test-data, test-screenshots, load-test, prompt-test, and the two generic
//      names fixtures and snapshots, which in this repo hold only test data (lib/debate/promptParity/snapshots 482 snapshot files, operations/devops/fixtures, promptParity/fixtures, ...).
//      A test HELPER (summary-viewer/src/test/setupDataRootGuard.ts, operations/devops/cohesion/test/helpers/fixture.mjs) is test code too, so the directory rule counts it.
//  NOT a rule, on purpose (t/2916#6, checked against every tracked file): `mocks/` is only docs/ux/mocks, 50 HTML design mocks that are real design work and DO count, and
//  `smoke/` is taxonomy-editor/smoke, where only the *.smoke.* specs are tests (serve-topics.mjs, playwright.config.mjs, run-smoke.mjs and the README are reviewable harness code).
const TEST_DIR_RE = /(^|\/)(__tests__|__mocks__|__fixtures__|__snapshots__|tests?|fixtures|snapshots|test-support|test-baselines|test-data|test-screenshots|load-test|prompt-test)\//i;
const TEST_NAME_RE = /\.(test|spec|smoke|fixture)\.[^/]+$|\.Tests\.ps1$|[_-]test\.[^/]+$|(^|\/)test_[^/]+\.py$|\.snap$|mutation-packet\.json$/i;
const GENERATED_PATH_RE = /\.generated\.[^/]+$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i;
/** PURE. Whether a path is test code or test data under this repo's real naming (see the survey above): a test file NAME anywhere, or a test-named directory outside docs/. */
export const isTestPath = (p) => {
  const path = String(p ?? '').replaceAll('\\', '/');
  return TEST_NAME_RE.test(path) || (!/^docs\//i.test(path) && TEST_DIR_RE.test(path));
};
/** PURE. Whether a path is generated (`*.generated.*`, or a package-lock.json, pnpm-lock.yaml or yarn.lock). */
export const isGeneratedPath = (p) => GENERATED_PATH_RE.test(String(p ?? '').replaceAll('\\', '/'));

/**
 * PURE. The slice-size signal (t/2886#2): the changed lines (additions + deletions) of the PR's NON-test, NON-generated files against `cap`
 * (over = strictly more than the cap, so exactly 400 does not warn). `files`: [{ filename, additions, deletions }]. A list as long as the API's
 * limit may be cut: `truncated` is true and the count is "at least". Returns { ok:false, reason } for an unusable list or a file with
 * non-integer counts, else { ok:true, counted, over, cap, files, excludedTest, excludedGenerated, truncated }.
 */
export function changedLinesOverCap({ files, cap = SLICE_LINE_CAP } = {}) {
  if (!Array.isArray(files)) return { ok: false, reason: 'the file list is not a list' };
  let counted = 0; let used = 0; let excludedTest = 0; let excludedGenerated = 0;
  for (const f of files) {
    const a = f?.additions; const d = f?.deletions;
    if (!Number.isInteger(a) || !Number.isInteger(d) || a < 0 || d < 0 || typeof f?.filename !== 'string') return { ok: false, reason: `file ${String(f?.filename ?? '?')} has no usable line counts` };
    if (isTestPath(f.filename)) { excludedTest += 1; continue; }
    if (isGeneratedPath(f.filename)) { excludedGenerated += 1; continue; }
    counted += a + d; used += 1;
  }
  return { ok: true, counted, over: counted > cap, cap, files: used, excludedTest, excludedGenerated, truncated: files.length >= PR_FILES_API_LIMIT };
}

const escData = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
/** PURE. A GitHub Actions `::warning` workflow command (annotation); the title and message are escaped, never trusted. */
export const warningAnnotation = (title, message) => `::warning title=${escProp(title)}::${escData(message)}`;

/** PURE. The annotation lines for the two signals' results (each result as returned above, or null when not computed). */
export function landingWarnings({ freeze = null, size = null, prNumber = '?' } = {}) {
  const out = [];
  if (freeze?.ok && freeze.newTickets.length) {
    for (const n of freeze.newTickets) {
      out.push(warningAnnotation('landing-vehicle: new ticket after the first review',
        `#${prNumber}: ${n.ticket} first appears in commit ${String(n.sha).slice(0, 9)} ("${n.headline.slice(0, 120)}") committed ${n.committerDate}, after the first review at ${freeze.firstReviewAt}. ` +
        'Train-freeze rule (t/2886): a ticket added after the first review costs another review round; land it on the next train instead. Warning only (it never fails this check).'));
    }
  }
  if (size?.ok && size.truncated) {
    // A list as long as the API limit may be cut: a count under the cap proves nothing (t/2916#3, Lead), so this is ALWAYS a visible annotation, over the cap or not.
    out.push(warningAnnotation('landing-vehicle: slice size incomplete',
      `#${prNumber}: the changed-file list reached the API limit of ${PR_FILES_API_LIMIT} files and may be cut, so the slice size is INCOMPLETE: the files read hold ${size.counted} non-test, non-generated changed lines in ${size.files} file(s) ` +
      `(cap ${size.cap}; ${size.excludedTest} test and ${size.excludedGenerated} generated file(s) not counted)${size.over ? ', which already exceeds the cap' : ', which says nothing about the files not read'}. Consider splitting it. Warning only (it never fails this check).`));
  } else if (size?.ok && size.over) {
    out.push(warningAnnotation('landing-vehicle: large slice',
      `#${prNumber} changes ${size.counted} non-test, non-generated lines in ${size.files} file(s) (cap ${size.cap}; ${size.excludedTest} test and ${size.excludedGenerated} generated file(s) not counted). ` +
      'Under 200 lines averages 1.2 reviewed heads and over 800 averages 2.4 (t/2884): consider splitting it. Warning only (it never fails this check).'));
  }
  return out;
}

/**
 * PURE. The verdict for one PR. `pr`: readPrFacts' shape. `ticket`: { title, status } of an incident
 * branch's ticket, or null when unread or unreadable (`ticketError` says why). `exempt`: a valid
 * exemptionVerdict result when --budget-exempt-review was given and checked. `nowIso` decides the grandfather.
 */
export function vehicleVerdict({ pr, nowIso, ticket = null, ticketError = null, exempt = null }) {
  if (isDependabotAuthor(pr.author)) return { allow: true, reason: 'dependabot' };
  const v = classifyBranch(pr.headRefName);
  if (v.kind === 'train') return { allow: true, reason: 'train', vehicle: v };
  if (v.kind === 'automated') return { allow: true, reason: 'automated', vehicle: v };
  if (v.kind === 'incident') {
    if (exempt?.valid) return { allow: true, reason: 'incident_exempt', vehicle: v, exempt };
    if (ticket && /^INCIDENT\b/i.test(String(ticket.title ?? '').trim()) && ['Open', 'InProgress'].includes(ticket.status)) {
      return { allow: true, reason: 'incident', vehicle: v };
    }
    if (!ticket && ticketError) return { allow: false, reason: 'vehicle_read_failed', vehicle: v, detail: `could not read ${v.ticket} (${ticketError})` };
    return {
      allow: false, reason: 'incident_not_open', vehicle: v,
      detail: ticket ? `${v.ticket} is "${String(ticket.title).slice(0, 80)}" (${ticket.status}); an incident PR needs an open ticket titled INCIDENT` : `${v.ticket} was not found`,
    };
  }
  if (v.kind === 'feature') {
    const f = ticketTableFacts(pr.body);
    if (f.tickets.length >= FEATURE_MIN_TICKETS || f.owners.length >= FEATURE_MIN_OWNERS) return { allow: true, reason: 'feature', vehicle: v, facts: f };
    const g = grandfather(pr, nowIso, v);
    if (g) return g;
    return {
      allow: false, reason: 'feature_too_small', vehicle: v, facts: f,
      detail: `its ticket table names ${f.tickets.length} ticket(s) and ${f.owners.length} owner(s); a feature PR needs ${FEATURE_MIN_TICKETS}+ tickets or ${FEATURE_MIN_OWNERS}+ owners`,
    };
  }
  const g = grandfather(pr, nowIso, v);
  if (g) return g;
  return { allow: false, reason: 'not_a_vehicle', vehicle: v, detail: `head branch "${pr.headRefName}" is not a landing vehicle` };
}

function grandfather(pr, nowIso, vehicle) {
  const created = Date.parse(pr.createdAt);
  const now = Date.parse(nowIso);
  if (Number.isFinite(created) && created < Date.parse(CUTOVER_ISO) && now < Date.parse(GRANDFATHER_UNTIL_ISO)) {
    return { allow: true, reason: 'grandfathered', vehicle };
  }
  return null;
}

/** PURE. The log line for an allowed verdict (a WARN for a grandfathered one). */
export function vehicleOkLine({ repo, prNumber, verdict: v }) {
  const head = `enqueue-pr: landing vehicle: #${prNumber} on ${repo}`;
  switch (v.reason) {
    case 'dependabot': return `${head} is a Dependabot PR (not checked).`;
    case 'train': return `${head} is an area train (${v.vehicle?.kind}).`;
    case 'automated': return `${head} is an automated base-image re-pin (docker/base-repin-*).`;
    case 'incident': return `${head} is an incident PR for open ${v.vehicle?.ticket}.`;
    case 'incident_exempt': return `${head} is an incident PR released by a ${v.exempt?.role} budget-exempt review.`;
    case 'feature': return `${head} is a feature PR (${v.facts?.tickets.length} ticket(s), ${v.facts?.owners.length} owner(s)).`;
    case 'grandfathered': return `WARN: ${head} is not a landing vehicle, but it was opened before the ${CUTOVER_ISO} cutover, so it is allowed until ${GRANDFATHER_UNTIL_ISO} (TL p/9#628). After that, land changes like it on an area train: ${TRAIN_LIST}.`;
    default: return `${head}: ${v.reason}.`;
  }
}

/** PURE. The refusal message. Keeps the "refusing to arm/enqueue #N on <repo> (<reason>)" shape the sweeps classify. */
export function vehicleRefusalMessage({ repo, prNumber, verdict: v }) {
  const problem = {
    not_a_vehicle: `${v.detail}.`,
    feature_too_small: `${v.detail}.`,
    incident_not_open: `${v.detail}.`,
    vehicle_read_failed: `could not read what the vehicle check needs (${v.detail ?? 'unknown error'}). An unreadable fact is a refusal, not a pass.`,
    budget_exempt_invalid: `the named budget-exempt review does not release #${prNumber}: ${v.detail ?? 'unknown'}.`,
    second_train_in_window: `${v.detail}`,
    budget_exempt_not_incident: `--budget-exempt-review is accepted only for an incident PR (incident/t<N>-<slug>); #${prNumber}'s head branch is "${v.branch ?? '?'}".`,
  }[v.reason] ?? `unexpected vehicle verdict ${JSON.stringify(v.reason)}.`;
  const steps = v.reason === 'vehicle_read_failed'
    ? 'check `gh auth status`, the API rate limit and the local Interweave daemon, then rerun.'
    : v.reason === 'second_train_in_window'
    ? 'edit the PR body (it does not move the head) to add the Urgency line, or let this train wait for the next close (06:00Z / 18:00Z), then rerun.'
    : `land the change on your area's train (${TRAIN_LIST}; owners in t/567), which closes at 06:00Z and 18:00Z. ` +
      `A feature PR (feat/t<N>-<slug>) is for a change spanning ${FEATURE_MIN_TICKETS}+ tickets or ${FEATURE_MIN_OWNERS}+ owners, listed in the body's ticket table. ` +
      'An incident PR (incident/t<N>-<slug>) needs an open ticket titled INCIDENT.';
  return `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (${v.reason}).\n` +
    `  Goal:       land #${prNumber} in a landing vehicle (docs/pr-landing.md, t/655).\n` +
    `  Problem:    ${problem}\n` +
    '  Location:   operations/devops/landing-vehicle.mjs (vehicleVerdict, t/656).\n' +
    `  Next steps: ${steps}`;
}

// ── t/1086, t/1842: one landing per area train per close (refused without an Urgency line) ────────────────────────────────────────────────────────────────
// The two closes are 01:00 and 13:00 US Eastern (06:00Z/18:00Z in winter, 05:00Z/17:00Z in summer), so the window is computed with the
// zone's own rules (Intl), never a fixed UTC-5. A second `train/<area>-*` PR for an area that already merged one in the current close window
// is refused unless its body has an Urgency line (t/1842; a WARN only before). A read failure only warns.
export const CLOSE_TZ = 'America/New_York';
export const CLOSE_HOURS = Object.freeze([1, 13]);

/** The zone's UTC offset (ms, local minus UTC) at an instant. */
function tzOffsetMs(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const v = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second) - Math.floor(ms / 1000) * 1000;
}

/** The UTC instant (ms) of a wall-clock hour in the zone. */
export function zonedToUtcMs(y, mo, d, h, tz = CLOSE_TZ) {
  const guess = Date.UTC(y, mo - 1, d, h, 0, 0);
  let utc = guess - tzOffsetMs(guess, tz);
  const again = guess - tzOffsetMs(utc, tz); // across a DST change the offset at the first answer differs
  if (again !== utc) utc = again;
  return utc;
}

/** PURE. The close window containing nowMs: { startMs, endMs, startIso, endIso, label } (it starts at the latest 01:00/13:00 local at or before now). */
export function closeWindow(nowMs, tz = CLOSE_TZ) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' });
  const v = Object.fromEntries(f.formatToParts(new Date(nowMs)).map((x) => [x.type, Number(x.value)]));
  const closes = [];
  for (const dayShift of [-1, 0, 1]) {
    const day = new Date(Date.UTC(v.year, v.month - 1, v.day + dayShift));
    for (const h of CLOSE_HOURS) closes.push(zonedToUtcMs(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, tz));
  }
  closes.sort((a, b) => a - b);
  const startMs = closes.filter((c) => c <= nowMs).pop();
  const endMs = closes.find((c) => c > nowMs);
  const local = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: tz, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(new Date(ms)).replace(',', '');
  return { startMs, endMs, startIso: new Date(startMs).toISOString(), endIso: new Date(endMs).toISOString(), label: `${local(startMs)} to ${local(endMs)}` };
}

/** PURE. The area of an area train branch (train/<area>-YYYYMMDD[x]), or null (the weekly docs train and everything else have none). */
export function trainArea(branch) {
  const m = TRAIN_RE.exec(String(branch ?? ''));
  return m ? m[1] : null;
}

/** PURE. A non-empty `parallel-train: <reason>` line in a PR body, or null. */
export function parallelTrainReason(body) {
  const m = /^[ \t]*parallel-train:[ \t]*(\S.*)$/im.exec(String(body ?? ''));
  return m ? m[1].trim() : null;
}

/** PURE. Whether an area train may proceed given the other open PRs. */
export function secondOpenTrainVerdict({ branch, prNumber, isDraft, body, openPullRequests }) {
  const area = trainArea(branch);
  if (!area || isDraft) return { allow: true, reason: 'not_an_active_area_train', area };
  if (!Array.isArray(openPullRequests)) return { allow: false, reason: 'open_train_list_unreadable', area };
  const conflicts = openPullRequests
    .filter((pr) => pr.number !== prNumber && pr.isDraft === false && trainArea(pr.headRefName) === area)
    .sort((a, b) => a.number - b.number);
  if (!conflicts.length) return { allow: true, reason: 'single_open_train', area, conflicts };
  if (parallelTrainReason(body)) return { allow: true, reason: 'parallel_train_exception', area, conflicts };
  return { allow: false, reason: 'second_open_train', area, conflicts };
}

/** PURE. Explicit PR-body record for a child ticket that remains to be pushed. */
export function hasChildStillToPush(body) {
  return String(body ?? '').split(/\r?\n/).some((line) => /^\s*(?:[-*]\s*)?child(?:ren)?\s+still\s+to\s+push\s*:\s*.*\bt\/\d+\b.*$/i.test(line));
}

/** PURE. The urgency line of a PR body ("Urgency: <reason>"). The reason must cite a ticket (t/N: an open INCIDENT or a run-blocking one) or a TL go (p/N#M). The reason, or null. */
export function urgencyReason(body) {
  const m = /^[ \t]*Urgency:[ \t]*(\S.*)$/im.exec(String(body ?? ''));
  const line = m ? m[1].trim() : '';
  return /\bt\/\d+\b|\bp\/\d+#\d+\b/.test(line) ? line : null;
}

/** The check run the merge-approval workflow posts (t/537). */
export const MERGE_APPROVAL_CHECK = 'merge-approval';
/** The GitHub App that posts it (ai-triad-merge-approval, App ID 5912670; .github/workflows/merge-approval.yml): a same-named check run from any other poster does not count. */
export const MERGE_APPROVAL_APP_ID = 5912670;
const SHA40 = /^[0-9a-f]{40}$/;

/**
 * PURE (t/2057, TL p/9#1692). Whether the PR has ALL its required approvals at `headSha`: its own `merge-approval` check run (rules A gate files, B tier approvals, C tier honesty, D design gate) is
 * COMPLETED with conclusion SUCCESS, posted by the merge-approval App, on exactly this head. `checkRuns`: the REST check-runs objects ({ name, status, conclusion, head_sha, app: { id }, id }).
 * FAILS CLOSED: a missing, pending, failed, neutral, other-sha, other-poster or unreadable run, a head that is not 40-hex lowercase, or a NEWER run of the same name that is not a success, is false.
 */
export function mergeApprovalSuccessAtHead(checkRuns, headSha) {
  if (!SHA40.test(String(headSha ?? '')) || !Array.isArray(checkRuns)) return false;
  const mine = checkRuns.filter((c) => c && c.name === MERGE_APPROVAL_CHECK && c.head_sha === headSha && c.app?.id === MERGE_APPROVAL_APP_ID);
  if (!mine.length) return false;
  const newest = mine.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a));   // GitHub shows the newest run of a name; a later failure outranks an earlier success
  return newest.status === 'completed' && newest.conclusion === 'success';
}

/** Impure. Reads the merge-approval check runs at one head. Throws on any failure (the caller treats a throw as NOT approved: fail closed). */
export function readMergeApprovalRuns(repo, headSha, ghFn) {
  const out = ghFn(['api', `repos/${repo}/commits/${headSha}/check-runs?check_name=${MERGE_APPROVAL_CHECK}&per_page=100`, '--jq', '.check_runs']);
  const runs = JSON.parse(out);
  if (!Array.isArray(runs)) throw new Error('the check-runs answer was not a list');
  return runs;
}

/**
 * PURE. The second-train-in-the-window verdict (t/1842, TL p/9#1560; warn-only under t/1086): { text, refuse, urgency }, or null when this is not a second train.
 * Exempt: a security train carrying a Security-fix: line, and whatever the caller marks exempt (an incident or budget-exempt release). Counts only PRs merged
 * inside the window. A second train is REFUSED unless it is `approved` (t/2057: its merge-approval check is success at the head, read by the caller) or the body has an "Urgency: <reason citing t/N or p/N#M>" line; either way it is allowed and `text` is the logged notice.
 * `merged`: gh's [{ number, headRefName, mergedAt }].
 */
export function trainWindowCheck({ repo, prNumber, branch, body = '', merged, window: w, exempt = false, approved = false }) {
  const area = trainArea(branch);
  if (!area || exempt) return null;
  if (area === 'security' && /^\s*Security-fix:/im.test(String(body))) return null;
  const earlier = (merged ?? []).filter((m) => m.number !== prNumber && trainArea(m.headRefName) === area && Date.parse(m.mergedAt) >= w.startMs && Date.parse(m.mergedAt) < w.endMs);
  if (!earlier.length) return null;
  const names = earlier.map((m) => `#${m.number} (${m.headRefName}, merged ${m.mergedAt})`).join(', ');
  const urgency = urgencyReason(body);
  const what = `#${prNumber} on ${repo} (${branch}) is another ${area} train landing in the same close window (${w.label}; ${w.startIso} to ${w.endIso}): ${names} already merged in it. One landing per area train per close (t/1086, t/567).`;
  // t/2057 (TL p/9#1692): a train whose merge-approval check is SUCCESS at its exact head has ALL its required approvals, so the window rule no longer holds it back; it stays a logged WARN naming the earlier trains.
  if (approved === true) return { refuse: false, urgency, approved: true, text: `WARN: enqueue-pr: ${what} Allowed: its merge-approval check run is success at the head (all required approvals, t/2057).${urgency ? ` Urgency line also present: ${urgency}` : ''}` };
  return urgency
    ? { refuse: false, urgency, text: `WARN: enqueue-pr: ${what} Allowed on the body's urgency reason: ${urgency}` }
    : { refuse: true, urgency: null, text: `${what} Add a body line "Urgency: <reason>" citing an open INCIDENT, a run-blocking ticket (t/N) or a TL go (p/N#M), or hold the change for the next close. A feature or incident PR is exempt.` };
}

/** Reads the recently merged PRs (the newest 100). Throws on any failure. */
export function readMergedTrains(repo, ghFn) {
  return JSON.parse(ghFn(['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', '100', '--json', 'number,headRefName,mergedAt']));
}

/** Reads one ticket's { title, status } from the local Interweave daemon. Throws on any failure. */
export async function readTicketViaDaemon(id, { daemon = DEFAULT_DAEMON } = {}) {
  const appRun = makeAppRun(assertLoopback(daemon));
  const t = await appRun('tickets', 'get', { id });
  if (!t || typeof t.title !== 'string' || typeof t.status !== 'string') throw new Error(`${id}: no title/status returned`);
  return { title: t.title, status: t.status };
}

/**
 * The vehicle check enqueuePR runs. Never throws. Returns the verdict plus { pr, calls } (the same
 * contract enqueuePR used for the budget check: allow, reason, detail, pr.headRefOid).
 */
export async function checkLandingVehicle(repo, prNumber, { gh: ghFn, exemptReviewId = null, by = null, now = Date.now(), readTicket = readTicketViaDaemon, log = console.log, warn = console.warn } = {}) {
  const nowIso = new Date(now).toISOString();
  let pr;
  try {
    pr = ghFn ? readPrFacts(repo, prNumber, ghFn) : readPrFacts(repo, prNumber);
  } catch (err) {
    warn(`WARN: enqueue-pr could not read #${prNumber} on ${repo} for the landing-vehicle check (${firstLine(err)}); refusing.`);
    return { allow: false, reason: 'vehicle_read_failed', detail: `reading #${prNumber} failed: ${firstLine(err)}`, calls: 1 };
  }
  const v = classifyBranch(pr.headRefName);
  let exempt = null;
  if (exemptReviewId != null) {
    if (v.kind !== 'incident' || isDependabotAuthor(pr.author)) return { allow: false, reason: 'budget_exempt_not_incident', branch: pr.headRefName, pr, calls: 1 };
    if (!(typeof by === 'string' && by.trim())) return { allow: false, reason: 'budget_exempt_invalid', detail: '--budget-exempt-review was given without --by, so the exemption cannot be attributed', pr, calls: 1 };
    const { review, error } = ghFn ? fetchExemptReview(repo, prNumber, exemptReviewId, ghFn) : fetchExemptReview(repo, prNumber, exemptReviewId);
    if (error) warn(`WARN: enqueue-pr could not read review ${exemptReviewId} on #${prNumber} (${firstLine(error)}); refusing.`);
    exempt = exemptionVerdict({ review, headSha: pr.headRefOid });
    if (!exempt.valid) return { allow: false, reason: 'budget_exempt_invalid', detail: exempt.detail, pr, calls: 2 };
    log(exemptLogLine({ repo, prNumber, headSha: pr.headRefOid, reviewId: exemptReviewId, role: exempt.role, by: by.trim(), reason: exempt.reason, at: nowIso }));
  }
  let ticket = null;
  let ticketError = null;
  if (v.kind === 'incident' && !exempt) {
    try {
      ticket = await readTicket(v.ticket);
    } catch (err) {
      ticketError = firstLine(err);
      warn(`WARN: enqueue-pr could not read ${v.ticket} for the incident check (${ticketError}); refusing.`);
    }
  }
  const verdict = vehicleVerdict({ pr, nowIso, ticket, ticketError, exempt });
  // t/1086, t/1842: a second same-area train in the window is refused unless the body has an Urgency line; a read failure only warns (this one check stays fail-open).
  let windowCalls = 0;
  if (verdict.allow && verdict.reason === 'train' && trainArea(pr.headRefName) && !isDependabotAuthor(pr.author)) {
    try {
      windowCalls = 1;
      const merged = readMergedTrains(repo, ghFn ?? ghDefault);
      const base = { repo, prNumber, branch: pr.headRefName, body: pr.body, merged, window: closeWindow(now), exempt: Boolean(exempt?.valid) };
      let second = trainWindowCheck(base);
      // t/2057: only a train that WOULD be refused is looked at again: one more read, of its merge-approval check run at the pinned head. A read failure, a missing, pending, failed or other-sha run keeps the refusal (fail closed).
      if (second?.refuse) {
        let approved = false; let why = '';
        try { windowCalls += 1; approved = mergeApprovalSuccessAtHead(readMergeApprovalRuns(repo, pr.headRefOid, ghFn ?? ghDefault), pr.headRefOid); if (!approved) why = 'its merge-approval check run is not a success at this head'; } catch (err) { why = `its merge-approval check run could not be read (${firstLine(err)})`; }
        if (approved) second = trainWindowCheck({ ...base, approved: true });
        else second = { ...second, text: `${second.text} (Not lifted by approval: ${why}.)` };
      }
      if (second?.refuse) return { allow: false, reason: 'second_train_in_window', detail: second.text, pr, calls: (exempt ? 2 : 1) + windowCalls };
      if (second) warn(second.text);
    } catch (err) {
      warn(`WARN: enqueue-pr could not read the merged train PRs for the one-landing-per-close check (${firstLine(err)}); not checked, nothing refused (t/1086).`);
    }
  }
  return { ...verdict, pr, calls: (exempt ? 2 : 1) + windowCalls };
}

function firstLine(err) {
  return String(err?.stderr || err?.message || err).trim().split('\n')[0];
}

// t/1568 (TL incident, #6313): a PR opened from train/community-20261208 is not a landing vehicle, and the CI check is
// advisory (t/1126), so only the enqueue refused it and the fix cost a replacement PR and two re-stamps. The pre-push hook
// now refuses such a name before it reaches GitHub. Pure core: suggestTrainArea, branchRefusalMessage. The CLI is
// `node operations/devops/landing-vehicle.mjs --classify <branch> [--paths-stdin]` (paths from stdin, one per line).

/** The path-to-area map, from docs/pr-landing.md's area list (first matching prefix wins; src/main and src/renderer ride train/renderer, t/735). */
export const PATH_AREAS = Object.freeze([
  ['operations/devops/', 'devops'],
  ['.github/', 'devops'],
  ['taxonomy-editor/src/server/', 'server'],
  ['taxonomy-editor/src/renderer/', 'renderer'],
  ['taxonomy-editor/src/main/', 'renderer'],
  ['summary-viewer/', 'renderer'],
  ['lib/debate/', 'debate'],
  ['lib/ai-client/', 'debate'],
  ['lib/', 'lib'],
  ['scripts/AITriad/', 'powershell'],
  ['ai-models.json', 'config'],
  ['research/', 'research'],
]);

/** PURE. { area, prefix } covering the most of `paths` (ties go to the earlier PATH_AREAS entry), or null when none matches. */
export function suggestTrainArea(paths) {
  const counts = new Map();
  for (const raw of paths ?? []) {
    const p = String(raw).replaceAll('\\', '/');
    const hit = PATH_AREAS.find(([prefix]) => p.startsWith(prefix));
    if (hit) counts.set(hit[0], (counts.get(hit[0]) ?? 0) + 1);
  }
  let best = null;
  for (const [prefix, area] of PATH_AREAS) {
    const n = counts.get(prefix) ?? 0;
    if (n > 0 && (!best || n > best.n)) best = { prefix, area, n };
  }
  return best ? { area: best.area, prefix: best.prefix } : null;
}

export const GUARDED_PREFIXES = Object.freeze(['train/', 'feat/', 'incident/']);

/** PURE. The refusal text for a pushed branch under train/, feat/ or incident/ that is not a vehicle, or null (valid, or another prefix). */
export function branchRefusalMessage(branch, paths = []) {
  const b = String(branch ?? '');
  if (!GUARDED_PREFIXES.some((p) => b.startsWith(p)) || classifyBranch(b).kind !== 'none') return null;
  const lines = [
    `Goal: push ${b} to GitHub as a landing vehicle.`,
    `Problem: ${b} is not a landing vehicle (docs/pr-landing.md), so its PR could not be enqueued and a renamed head closes the PR.`,
    `Location: branch name ${b}`,
    `Next Steps: rename the branch to one of ${TRAIN_LIST}, feat/t<N>-<slug> (3+ tickets or 2+ owners) or incident/t<N>-<slug>. The train suffix is a date and at most ONE lowercase letter (train/debate-20261204b, not -pm).`,
  ];
  const s = b.startsWith('train/') ? suggestTrainArea(paths) : null;
  if (s) lines.push(`Your pushed paths are mostly under ${s.prefix}: use train/${s.area}-YYYYMMDD.`);
  return lines.join('\n');
}

export const BRANCH_REFUSED_EXIT = 3;

function runBranchGuardCli(argv, { readStdin = () => readFileSync(0, 'utf8'), out = console.error } = {}) {
  const i = argv.indexOf('--classify');
  const branch = i >= 0 ? argv[i + 1] : undefined;
  if (!branch) { out('Usage: node operations/devops/landing-vehicle.mjs --classify <branch> [--paths-stdin]'); return 2; }
  const paths = argv.includes('--paths-stdin') ? readStdin().split(/\r?\n/).filter(Boolean) : [];
  const msg = branchRefusalMessage(branch, paths);
  if (!msg) return 0;
  out(`pre-push: BLOCKED ${branch} is not a landing vehicle (t/1568).\n${msg}`);
  return BRANCH_REFUSED_EXIT;
}
export { runBranchGuardCli };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === '--classify') {
  process.exitCode = runBranchGuardCli(process.argv.slice(2));
}
