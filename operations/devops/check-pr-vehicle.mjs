// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1126 and t/2566: fail fast on an invalid landing vehicle and a second open train for an area.
// t/2865 (TL t/2865#11): the feature ticket-table and Requires: line checks also run here, at PR open.
// The job is an early signal only; it is deliberately not in ci-gate or branch protection.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  changedLinesOverCap, classifyBranch, landingWarnings, newTicketsAfterFirstReview, secondOpenTrainVerdict, trainArea, vehicleRefusalMessage, vehicleVerdict, warningAnnotation,
} from './landing-vehicle.mjs';
import { REQUIRES_ROLES, requiredRolesOfDescription } from './role-review-verdicts.mjs';

const SUFFIX_HINT = 'The suffix after the date is ONE optional lowercase letter (train/devops-20261204b); `-pm`, `-am` and the like are not accepted. ' +
  'Renaming a head branch closes the PR, so open the PR from a correctly named branch.';
const MAX_OPEN_PULL_REQUESTS = 1000;
const errorText = (error) => String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 200);

/** PURE. { ok, lines[] } for a PR's head branch and, for an active area train, its open-train set. */
export function checkPrVehicle({ pr, repo = '<repo>', nowIso = new Date().toISOString(), openPullRequests, openPullRequestsError }) {
  const kind = classifyBranch(pr.headRefName).kind;
  // t/2865#14: collect body, branch, and open-train findings before deciding draft severity.
  const findings = [];
  const addFinding = (text, warnOnDraft = false) => findings.push({ text, warnOnDraft });
  let code;
  let successLine;

  if (kind === 'feature') {
    const table = vehicleVerdict({ pr, nowIso });
    if (!table.allow) addFinding(vehicleRefusalMessage({ repo, prNumber: pr.number ?? '?', verdict: table }), true);
    else successLine = `landing vehicle: ${pr.headRefName} is a feature branch; its ticket table was checked at PR open and is complete.`;
  }
  const req = requiredRolesOfDescription(pr.body ?? '');
  if (req.unknown.length) {
    addFinding(`check-pr-vehicle: #${pr.number ?? '?'} has a Requires: line naming a role this check does not know (${req.unknown.join(', ')}); known roles: ${REQUIRES_ROLES.join(', ')}; write the line as: Requires: Quality, Security`, true);
  }

  if (kind === 'incident') {
    successLine = `landing vehicle: ${pr.headRefName} is an incident branch; its INCIDENT-ticket rule is checked when it is enqueued.`;
  } else if (kind !== 'feature') {
    const verdict = vehicleVerdict({ pr: { ...pr, body: '' }, nowIso });
    if (!verdict.allow) {
      addFinding(vehicleRefusalMessage({ repo, prNumber: pr.number ?? '?', verdict }));
      addFinding(`  Branch name: ${SUFFIX_HINT}`);
    } else {
      successLine = `landing vehicle: ${pr.headRefName} is allowed (${verdict.reason}).`;
      if (trainArea(pr.headRefName)) {
        const trainVerdict = secondOpenTrainVerdict({ branch: pr.headRefName, prNumber: pr.number, isDraft: pr.isDraft === true, body: pr.body, openPullRequests });
        if (trainVerdict.reason === 'open_train_list_unreadable') {
          code = 2;
          addFinding(openPullRequestsError
            ? `check-pr-vehicle: could not verify open ${trainVerdict.area} trains: ${openPullRequestsError}. Refusing to pass.`
            : `check-pr-vehicle: could not verify open ${trainVerdict.area} trains; refusing to pass without the open-PR list.`);
        } else if (!trainVerdict.allow) {
          const conflict = trainVerdict.conflicts[0];
          addFinding(`landing-vehicle-check: #${pr.number ?? '?'} is a second open ${trainVerdict.area} train (other open train #${conflict.number}). Fold this PR into #${conflict.number}, or mark this PR draft. To proceed in parallel, add a non-empty "parallel-train: <reason>" line; the PR Doctor reports that exception to the Tech Lead.`);
        } else if (trainVerdict.reason === 'parallel_train_exception') {
          successLine = `landing vehicle: ${pr.headRefName} uses a parallel-train exception; the PR Doctor will report it to the Tech Lead.`;
        }
      }
    }
  }

  const lines = findings.map(({ text: finding, warnOnDraft }) => pr.isDraft === true && warnOnDraft
    ? warningAnnotation('landing-vehicle: PR-open check', finding)
    : finding);
  if (code) return { ok: false, code, lines };
  if (findings.some(({ warnOnDraft }) => pr.isDraft !== true || !warnOnDraft)) return { ok: false, lines };
  if (findings.length) return { ok: true, lines };
  return { ok: true, lines: [successLine] };
}

/** Reads and validates the full open-PR list; a capped result is not treated as complete. */
export function readOpenPullRequests(repo, exec = execFileSync) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo ?? ''))) return { ok: false, error: 'GITHUB_REPOSITORY is missing or malformed' };
  let output;
  try {
    output = exec('gh', ['pr', 'list', '--repo', repo, '--state', 'open', '--limit', String(MAX_OPEN_PULL_REQUESTS), '--json', 'number,isDraft,headRefName'], { encoding: 'utf8' });
  } catch (error) {
    return { ok: false, error: `gh pr list failed: ${errorText(error)}` };
  }
  let pulls;
  try {
    pulls = JSON.parse(String(output));
  } catch (error) {
    return { ok: false, error: `gh pr list returned invalid JSON: ${errorText(error)}` };
  }
  if (!Array.isArray(pulls) || pulls.length >= MAX_OPEN_PULL_REQUESTS) return { ok: false, error: 'gh pr list was not a complete array of fewer than 1000 open PRs' };
  for (const pr of pulls) {
    if (!Number.isInteger(pr?.number) || pr.number < 1 || typeof pr.isDraft !== 'boolean' || typeof pr.headRefName !== 'string') {
      return { ok: false, error: 'gh pr list returned an entry missing number, isDraft or headRefName' };
    }
  }
  return { ok: true, pullRequests: pulls };
}

// t/2886, t/2916: the two warn-only signals read three lists of the PR through the REST API (one `gh api --paginate` each). The commit list API stops at 250
// commits and the file list at 3000: a list that long may be cut, so the commit signal is not evaluated and the size signal says "at least".
export const PR_COMMITS_API_LIMIT = 250;
const GH_TIMEOUT_MS = 60_000;

/** Reads one paginated list as parsed objects (one JSON object per line from `--jq '.[]|tojson'`). Throws on any failure. */
function readPages(path, exec) {
  const out = exec('gh', ['api', '--paginate', path, '--jq', '.[]|tojson'], { encoding: 'utf8', timeout: GH_TIMEOUT_MS, maxBuffer: 1 << 26 });
  return String(out).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

/**
 * Reads { commits, reviews, files } of one PR for the two warnings. Each list is read on its own: a failure leaves that list null and
 * adds a sentence to `errors`, so one unreadable list never hides the other signal. Never throws. `freeze: false` (a feature PR: the train-freeze rule is for trains only,
 * t/2886#1) reads only the file list.
 */
export function readWarningFacts(repo, number, exec = execFileSync, { freeze = true } = {}) {
  const facts = { commits: null, reviews: null, files: null, errors: [] };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo ?? '')) || !Number.isInteger(number) || number < 1) {
    facts.errors.push('the repository or the PR number is missing or malformed');
    return facts;
  }
  const base = `repos/${repo}/pulls/${number}`;
  if (freeze) try {
    const commits = readPages(`${base}/commits?per_page=100`, exec).map((c) => ({ sha: c.sha, headline: String(c.commit?.message ?? '').split('\n')[0], committerDate: c.commit?.committer?.date, authorDate: c.commit?.author?.date }));
    if (commits.length >= PR_COMMITS_API_LIMIT) facts.errors.push(`the commit list has ${commits.length} entries, the API's limit, so it may be cut`);
    else facts.commits = commits;
  } catch (error) { facts.errors.push(`could not read the commits (${errorText(error)})`); }
  if (freeze) try {
    facts.reviews = readPages(`${base}/reviews?per_page=100`, exec).map((r) => ({ state: r.state, submittedAt: r.submitted_at }));
  } catch (error) { facts.errors.push(`could not read the reviews (${errorText(error)})`); }
  try {
    facts.files = readPages(`${base}/files?per_page=100`, exec).map((f) => ({ filename: f.filename, additions: f.additions, deletions: f.deletions }));
  } catch (error) { facts.errors.push(`could not read the changed files (${errorText(error)})`); }
  return facts;
}

/** PURE. The `::warning` annotations for a train or feature PR from what was read; a list that could not be read or used becomes ONE visible warning, never a silent skip and never a failure. */
export function warningLines({ facts, prNumber, freeze: runFreeze = true }) {
  const out = [];
  const unavailable = [...(facts?.errors ?? [])];
  let freeze = null; let size = null;
  if (runFreeze && facts?.commits && facts?.reviews) {
    freeze = newTicketsAfterFirstReview({ commits: facts.commits, reviews: facts.reviews });
    if (!freeze.ok) { unavailable.push(`the post-first-review ticket check could not use the data (${freeze.reason})`); freeze = null; }
  }
  if (facts?.files) {
    size = changedLinesOverCap({ files: facts.files });
    if (!size.ok) { unavailable.push(`the slice-size check could not use the data (${size.reason})`); size = null; }
  }
  out.push(...landingWarnings({ freeze, size, prNumber }));
  if (!facts) unavailable.push('no data was read');
  if (unavailable.length) {
    out.push(warningAnnotation('landing-vehicle: warning checks not fully evaluated',
      `#${prNumber}: ${unavailable.join('; ')}. The post-first-review ticket and slice-size warnings were not (fully) evaluated; they are warnings only, so this check is not affected.`));
  }
  return out;
}

/** Reads the inputs from `env` and returns { code, lines[], warnings[] } (warnings: `::warning` annotations; they never change `code`). */
export function runCheck(env = process.env, nowIso = new Date().toISOString(), { readPullRequests = readOpenPullRequests, readFacts = (repo, number, opts) => readWarningFacts(repo, number, execFileSync, opts) } = {}) {
  const head = String(env.PR_HEAD_REF ?? '').trim();
  if (!head) return { code: 2, lines: ['check-pr-vehicle: PR_HEAD_REF is not set; nothing to check (the job must run on a pull_request event).'] };
  const number = Number(env.PR_NUMBER);
  const validNumber = Number.isInteger(number) && number > 0 ? number : undefined;
  const area = trainArea(head);
  const isDraftValue = env.PR_IS_DRAFT;
  let openPullRequests;
  let openPullRequestsError;
  if (area && isDraftValue !== 'true' && isDraftValue !== 'false') return { code: 2, lines: ['check-pr-vehicle: PR_IS_DRAFT is not set to true or false; cannot safely count open trains.'] };
  if (area && isDraftValue === 'false') {
    if (!validNumber) return { code: 2, lines: ['check-pr-vehicle: PR_NUMBER is missing or invalid; cannot exclude the current PR from the open-train list.'] };
    const result = readPullRequests(env.GITHUB_REPOSITORY || '');
    if (result?.ok) openPullRequests = result.pullRequests;
    else openPullRequestsError = result?.error ?? 'open-PR reader returned no result';
  }
  const r = checkPrVehicle({
    pr: { headRefName: head, author: env.PR_AUTHOR ?? '', createdAt: env.PR_CREATED_AT ?? nowIso, number: validNumber, isDraft: isDraftValue === 'true', body: env.PR_BODY ?? '' },
    repo: env.GITHUB_REPOSITORY || '<repo>', nowIso, openPullRequests, openPullRequestsError,
  });
  // t/2886, t/2916: the two warn-only signals, for train and feature PRs only. They are computed AFTER the verdict and cannot change it: any failure inside
  // is caught and becomes a visible `::warning` line, never an exception and never a different exit code.
  const kind = classifyBranch(head).kind;
  let warnings = [];
  if (kind === 'train' || kind === 'feature') {
    try {
      const freeze = kind === 'train';   // t/2886#1: the train-freeze signal is for TRAINS; a feature PR gets the size signal only (Lead t/2916#3)
      const facts = validNumber ? readFacts(env.GITHUB_REPOSITORY || '', validNumber, { freeze }) : { errors: ['PR_NUMBER is missing or invalid'] };
      warnings = warningLines({ facts, prNumber: validNumber ?? '?', freeze });
    } catch (error) {
      warnings = [warningAnnotation('landing-vehicle: warning checks not evaluated', `#${validNumber ?? '?'}: ${errorText(error)}. They are warnings only, so this check is not affected.`)];
    }
  }
  return { code: r.code ?? (r.ok ? 0 : 1), lines: r.lines, warnings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, lines, warnings = [] } = runCheck();
  for (const l of lines) (code === 0 ? console.log : console.error)(l);
  for (const w of warnings) console.log(w);   // a workflow command is read from stdout; it never changes the exit code
  process.exit(code);
}
