// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2058 (TL ruling p/9#1692, refined p/9#1694): STAMP CARRY-OVER. An approval review bound to an earlier head C of a PR counts at the current head H when the
// delta C...H is PROVEN, by this code from GitHub's own data, to touch only test files. About ten re-stamps on 12-11 were for test-only head moves (Quality's pins,
// CodeQL-driven test additions): each void made three reviewers re-post at a head whose product code was byte-identical.
//
// TRUST MODEL (what makes this safe to read):
//  - The claim "this delta is test-only" is COMPUTED here from the PR's own commit list and the compare API's file list. It is never read from the PR body, a comment,
//    a label or anything an author can write. No comment is ever an input: the record this module produces goes into the merge-approval check's summary, nothing reads it back.
//  - An approval carries to H only when ALL hold for its commit C (carriedHeads / classifyDelta):
//      1. C is an ancestor of H ALONG THE PR'S OWN COMMIT LIST (the commits API, so a force-pushed-away C is not there), C != H, and the compare API agrees:
//         status `ahead`, behind_by 0, merge_base == C, ahead_by == the number of PR commits after C. Chains are judged on C...H AS A WHOLE, never by hops.
//      2. The compare file list is COMPLETE (fewer than 300 files; the API cuts at 300) and every entry is `added` or `modified` (never removed, renamed, copied, changed...), and
//         every path passes isTestPath, a conservative ALLOWLIST (below), and NO path is a gate file (gate-file-change.mjs isGateFile, so the test of a gate script does NOT
//         carry), a workflow, or anything under .github/.
//      3. The approval is a reviewer-App review in state APPROVED whose body parses with the CLOSED grammar of approvalBodyCarries: `Approved (<role>):` for Tech Lead, Security,
//         Quality or Design (never Second Opinion: its T2 clearance is its own to re-confirm), then no request word, except the two stamp-only sentence shapes.
//      4. No CHANGES_REQUESTED review of the same role from the reviewer App came after it. (A CHANGES_REQUESTED or DISMISSED review is never rewritten, and the gate's own
//         sticky-block rules still see it: carrying only ever changes the commit of an APPROVED review.)
//  - Anything unreadable (commit list, compare, a malformed answer) carries NOTHING. The functions never throw: an error is a refusal with a reason.
//  - Carrying changes no verdict logic. It rewrites the commit id of a carried APPROVED review to the head (and keeps `carried_from`), so every existing reader of
//    "an approval at the head" sees it through its own unchanged rules. Rule B of merge-approval still demands each role's own stamp at the head: an approval that is
//    only conditional on another reviewer's stamp carries, the other reviewer's stamp does not come with it.

import { canonicalRole } from './role-review-verdicts.mjs';
import { CODE_UNDER_TEST, isGateFile } from './gate-file-change.mjs';

export const CARRY_ROLES = Object.freeze(['Tech Lead', 'Security', 'Quality', 'Design']);
/**
 * The compare API returns files PAGE BY PAGE (up to 300 in all) and every reader here asks for ONE page of this size (per_page=100). A full page may have more behind it, so at or above this
 * count the list may be cut short and is unreadable (fail closed): a delta of 100 or more files never carries. (The ticket said 300; the page size, not the API maximum, is what one request returns.)
 */
export const COMPARE_FILE_CAP = 100;
export const COMPARE_PAGE_SIZE = 100;
export const MAX_BODY_CHARS = 8000;
const SHA_RE = /^[0-9a-f]{40}$/;

// ---- the test-path allowlist --------------------------------------------------------------------------------------------------------------------------------------
const TEST_FILE = [
  /\.test\.(?:mjs|cjs|js|ts|tsx|jsx)$/,
  /\.Tests\.ps1$/,
  /\.test\.py$/,
  /(?:^|\/)test_[^/]+\.py$/,
];
const TEST_DIR = /(?:^|\/)(?:__tests__|tests|__fixtures__)\//;

/** PURE. A conservative allowlist of repo-relative paths that are tests or their fixtures. Not config, not package.json, not a snapshot outside those directories, nothing under .github/. */
export function isTestPath(path) {
  if (typeof path !== 'string' || !path || path.length > 500) return false;
  if (path.includes('\\') || path.includes('\0') || path.startsWith('/') || path.split('/').some((s) => s === '..' || s === '.' || s === '')) return false;
  if (path.startsWith('.github/')) return false;
  return TEST_FILE.some((re) => re.test(path)) || TEST_DIR.test(path);
}

/**
 * PURE. A test file that must NOT carry because it tests a gate: the file is itself a gate file or in CODE_UNDER_TEST (gate-file-change.mjs lists), its SUBJECT (the name without `.test`/`.Tests`) is a gate file
 * (landing-vehicle.test.mjs tests landing-vehicle.mjs, a GATE_SCRIPT), or it is a test of a workflow (a basename with `workflow` under operations/devops/). A test of a gate can change what the gate decides.
 */
export function isGateTest(path) {
  const p = String(path ?? '');
  if (isGateFile(p) || CODE_UNDER_TEST.includes(p)) return true;
  const subject = p.replace(/\.test\.(mjs|cjs|js|ts|tsx|jsx)$/, '.$1').replace(/\.Tests\.ps1$/, '.ps1').replace(/\.test\.py$/, '.py');
  if (subject !== p && isGateFile(subject)) return true;
  return /^operations\/devops\//.test(p) && /workflow/i.test(p.slice(p.lastIndexOf('/') + 1));
}

// ---- the closed grammar for an approval body -----------------------------------------------------------------------------------------------------------------------
const ROLES_IN_SENTENCE = '(?:Quality|Security|Tech Lead|Second Opinion)';
const STAMP_ONLY = [
  new RegExp(`^Requires: ${ROLES_IN_SENTENCE}(?: (?:stamp|approval))?(?: at (?:this|the) head)?\\.?$`, 'i'),
  new RegExp(`^${ROLES_IN_SENTENCE}'s (?:stamp|approval) is still (?:required|outstanding)\\.?$`, 'i'),
];
// ANY other sentence containing one of these fails closed (it may be a request). Broad on purpose: a plain approval says what was read, not what must happen.
const REQUEST_WORD = /\b(?:please|must|need|needs|needed|fix|fixes|fixed|change|changes|changed|add|adds|added|remove|removes|removed|before|until|blockers?|should|require|requires|required|unless|once|condition|conditional|conditions|pending|todo|wait|waiting|hold|still|follow-?up|after|provided|if|outstanding|awaiting|missing|open|incomplete|not yet|yet)\b/i;

/**
 * PURE. Does this review body allow its approval to carry? Returns { carries, role, reason }. `carries` only for a body that starts `Approved (<role>):` with a role in CARRY_ROLES
 * (after the alias map) and whose remaining sentences are each a stamp-only sentence (the two shapes above, case-insensitive, trailing period allowed) or free of every request word.
 * Anything else is `carries: false` with the reason; nothing is guessed from free text.
 */
export function approvalBodyCarries(body) {
  const text = String(body ?? '').trim();
  if (!text) return { carries: false, role: null, reason: 'the review has no body' };
  if (text.length > MAX_BODY_CHARS) return { carries: false, role: null, reason: `the review body is longer than ${MAX_BODY_CHARS} characters` };
  const m = /^Approved \(([^)\n]{1,60})\):\s*([\s\S]*)$/.exec(text);
  if (!m) return { carries: false, role: null, reason: 'the body does not start with "Approved (<role>):"' };
  const role = canonicalRole(m[1].trim());
  if (!CARRY_ROLES.includes(role)) return { carries: false, role, reason: `${role} approvals are not carried (only ${CARRY_ROLES.join(', ')})` };
  const sentences = m[2].split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  for (const s of sentences) {
    if (STAMP_ONLY.some((re) => re.test(s))) continue;
    if (REQUEST_WORD.test(s)) return { carries: false, role, reason: `a sentence contains a request word and is not a stamp-only sentence: "${s.slice(0, 80)}"` };
  }
  return { carries: true, role, reason: null };
}

// ---- the delta ------------------------------------------------------------------------------------------------------------------------------------------------------
/**
 * PURE. Whether the compare of C...H proves a test-only, gate-free, ancestry-clean delta. `compare` is the compare API's answer
 * ({ status, ahead_by, behind_by, merge_base_commit: { sha }, files: [{ filename, status }] }); `prCommits` the PR's commit shas oldest first; `head` its last. Returns { ok, reason, paths }.
 */
export function classifyDelta({ compare, base, head, prCommits }) {
  const no = (reason) => ({ ok: false, reason, paths: [] });
  if (!SHA_RE.test(String(base ?? '')) || !SHA_RE.test(String(head ?? ''))) return no('a commit id is missing or malformed');
  if (base === head) return no('the approval is already at the head');
  if (!Array.isArray(prCommits) || prCommits.length === 0 || prCommits.some((s) => !SHA_RE.test(String(s)))) return no('the PR commit list is unreadable');
  if (prCommits[prCommits.length - 1] !== head) return no('the head is not the last commit of the PR list');
  const at = prCommits.indexOf(base);
  if (at < 0) return no('the approved commit is not on the PR\'s own commit list (rewritten history)');
  if (!compare || typeof compare !== 'object') return no('the compare answer is unreadable');
  if (compare.status !== 'ahead') return no(`the compare status is ${JSON.stringify(compare.status ?? null)}, not ahead`);
  if (compare.behind_by !== 0) return no('the head is not strictly ahead of the approved commit');
  if (compare.merge_base_commit?.sha !== base) return no('the merge base of the two commits is not the approved commit');
  if (compare.ahead_by !== prCommits.length - 1 - at) return no('the compare and the PR commit list disagree on the number of commits after the approved one');
  const files = compare.files;
  if (!Array.isArray(files)) return no('the compare file list is missing');
  if (files.length === 0) return no('the compare lists no files');
  if (files.length >= COMPARE_FILE_CAP) return no(`the compare lists ${files.length} files, at or above the ${COMPARE_FILE_CAP} the API cuts at`);
  const paths = [];
  for (const f of files) {
    const p = f?.filename;
    if (typeof p !== 'string' || !p) return no('a compare entry has no filename');
    if (f.status !== 'added' && f.status !== 'modified') return no(`${p} is ${JSON.stringify(f.status ?? null)}, only added or modified test files carry`);
    if (f.previous_filename) return no(`${p} has a previous filename (a rename)`);
    if (isGateFile(p) || isGateTest(p) || p.startsWith('.github/')) return no(`${p} is a gate, a test of a gate, a workflow or a .github file`);
    if (!isTestPath(p)) return no(`${p} is not a test file`);
    paths.push(p);
  }
  return { ok: true, reason: null, paths: paths.sort() };
}

// ---- the reviews ------------------------------------------------------------------------------------------------------------------------------------------------------
/**
 * Decides which earlier approvals count at `headSha` and returns the reviews with those APPROVED reviews' commit id rewritten to the head.
 * `reviews`: REST-shaped ({ id, state, commit_id, body, submitted_at, user: { login } }). `compareFn(base, head)` -> the compare answer or throws.
 * `prCommits`: the PR's commit shas oldest first, or null when unreadable (then nothing carries). Never throws.
 * Returns { reviews, carried: [{ id, role, from, to, paths }], refused: [{ id, role, from, why }] } (refused holds only reviews that WOULD have been candidates).
 */
export function carryApprovals({ reviews, headSha, prCommits, compareFn, reviewerLogin }) {
  const list = Array.isArray(reviews) ? reviews : [];
  const carried = []; const refused = [];
  const deltas = new Map();   // base -> classifyDelta result (one compare per distinct earlier head)
  const out = list.map((r) => {
    try {
      if (!r || r.user?.login !== reviewerLogin || r.state !== 'APPROVED' || !SHA_RE.test(String(r.commit_id ?? '')) || r.commit_id === headSha) return r;
      const b = approvalBodyCarries(r.body);
      if (!b.carries) { refused.push({ id: r.id ?? null, role: b.role, from: r.commit_id, why: b.reason }); return r; }
      const blocked = list.find((x) => x && x.user?.login === reviewerLogin && x.state === 'CHANGES_REQUESTED' && Date.parse(x.submitted_at) >= Date.parse(r.submitted_at) && approvalRoleOf(x.body) === b.role);
      if (blocked) { refused.push({ id: r.id ?? null, role: b.role, from: r.commit_id, why: `a later CHANGES_REQUESTED review (${blocked.id ?? 'id unknown'}) from the same role` }); return r; }
      if (!deltas.has(r.commit_id)) {
        let d;
        try { d = classifyDelta({ compare: prCommits ? compareFn(r.commit_id, headSha) : null, base: r.commit_id, head: headSha, prCommits }); } catch (e) { d = { ok: false, reason: `the compare could not be read (${String(e?.message ?? e).split('\n')[0].slice(0, 120)})`, paths: [] }; }
        deltas.set(r.commit_id, d);
      }
      const d = deltas.get(r.commit_id);
      if (!d.ok) { refused.push({ id: r.id ?? null, role: b.role, from: r.commit_id, why: d.reason }); return r; }
      carried.push({ id: r.id ?? null, role: b.role, from: r.commit_id, to: headSha, paths: d.paths });
      return { ...r, commit_id: headSha, carried_from: r.commit_id };
    } catch (e) {
      refused.push({ id: r?.id ?? null, role: null, from: r?.commit_id ?? null, why: `could not evaluate (${String(e?.message ?? e).split('\n')[0].slice(0, 120)})` });
      return r;
    }
  });
  return { reviews: out, carried, refused };
}

function approvalRoleOf(body) {
  const m = /^(?:Approved|Changes requested) \(([^)\n]{1,60})\)/.exec(String(body ?? '').trim());
  return m ? canonicalRole(m[1].trim()) : null;
}

/** PURE. The one-line record per carried approval, for the merge-approval check summary (a record, never an input). */
export function carryRecordLines(carried) {
  return carried.map((c) => `Approval carry-over: ${c.role} review ${c.id ?? 'id unknown'} at ${String(c.from).slice(0, 9)} counts at ${String(c.to).slice(0, 9)}: delta ${String(c.from).slice(0, 9)}...${String(c.to).slice(0, 9)} touches only test files: ${c.paths.join(', ')}`);
}

// ---- readers (gh shim, and the REST-client shim the merge-approval workflow uses) ----------------------------------------------------------------------------------
/** The PR's commit shas, oldest first, via an injected `ghJson(args) -> parsed JSON`. Returns null when unreadable. */
export function readPrCommitsViaGh(repo, prNumber, ghText) {
  try {
    const out = ghText(['api', '--paginate', `repos/${repo}/pulls/${prNumber}/commits?per_page=100`, '--jq', '.[].sha']);
    const shas = String(out).split('\n').map((s) => s.trim()).filter(Boolean);
    return shas.length && shas.every((s) => SHA_RE.test(s)) ? shas : null;
  } catch { return null; }
}

/** The compare answer via gh. `--jq` keeps only the fields the decision reads. Throws on failure (carryApprovals turns it into a refusal). */
export function compareViaGh(repo, base, head, ghText) {
  const out = ghText(['api', `repos/${repo}/compare/${base}...${head}?per_page=${COMPARE_PAGE_SIZE}`, '--jq', '{status, ahead_by, behind_by, merge_base_commit: {sha: .merge_base_commit.sha}, files: [.files[]? | {filename, status, previous_filename}]}']);
  return JSON.parse(out);
}

/**
 * Async front for readers whose reads are promises (the merge-approval workflow's REST client). Makes NO request unless some review is a real carry CANDIDATE (a reviewer-App APPROVED review at
 * another well-formed commit whose body passes the grammar): an ordinary PR costs nothing. Then it reads the PR's commit list once and one compare per distinct earlier head, and hands the answers to
 * the pure carryApprovals. `readCommits()` -> shas oldest first or null; `readCompare(base, head)` -> the compare answer. A rejected read is a refusal for what it served. Never throws.
 */
export async function carryApprovalsAsync({ reviews, headSha, reviewerLogin, readCommits, readCompare }) {
  const list = Array.isArray(reviews) ? reviews : [];
  const bases = [];
  for (const r of list) {
    try {
      if (r && r.user?.login === reviewerLogin && r.state === 'APPROVED' && SHA_RE.test(String(r.commit_id ?? '')) && r.commit_id !== headSha && approvalBodyCarries(r.body).carries && !bases.includes(r.commit_id)) bases.push(r.commit_id);
    } catch { /* an unreadable review is not a candidate */ }
  }
  if (bases.length === 0) return carryApprovals({ reviews: list, headSha, prCommits: null, compareFn: () => null, reviewerLogin });
  let prCommits = null;
  try { prCommits = await readCommits(); } catch { prCommits = null; }
  const answers = new Map();
  if (prCommits) {
    for (const b of bases) {
      try { answers.set(b, { ok: await readCompare(b, headSha) }); } catch (e) { answers.set(b, { error: e }); }
    }
  }
  return carryApprovals({
    reviews: list, headSha, prCommits, reviewerLogin,
    compareFn: (b) => { const a = answers.get(b); if (!a || a.error) throw (a?.error ?? new Error('no compare answer')); return a.ok; },
  });
}

/** A compare answer in the shape classifyDelta reads, from either client (REST data object or the gh --jq object). */
export function compareShape(d) {
  return { status: d?.status, ahead_by: d?.ahead_by, behind_by: d?.behind_by, merge_base_commit: { sha: d?.merge_base_commit?.sha }, files: Array.isArray(d?.files) ? d.files.map((f) => ({ filename: f.filename, status: f.status, previous_filename: f.previous_filename })) : undefined };
}
