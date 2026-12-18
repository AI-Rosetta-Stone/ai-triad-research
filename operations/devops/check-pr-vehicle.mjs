// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1126 and t/2566: fail fast on an invalid landing vehicle and a second open train for an area.
// The job is an early signal only; it is deliberately not in ci-gate or branch protection.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { classifyBranch, secondOpenTrainVerdict, trainArea, vehicleRefusalMessage, vehicleVerdict } from './landing-vehicle.mjs';

const SUFFIX_HINT = 'The suffix after the date is ONE optional lowercase letter (train/devops-20261204b); `-pm`, `-am` and the like are not accepted. ' +
  'Renaming a head branch closes the PR, so open the PR from a correctly named branch.';
const MAX_OPEN_PULL_REQUESTS = 1000;
const errorText = (error) => String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 200);

/** PURE. { ok, lines[] } for a PR's head branch and, for an active area train, its open-train set. */
export function checkPrVehicle({ pr, repo = '<repo>', nowIso = new Date().toISOString(), openPullRequests }) {
  const kind = classifyBranch(pr.headRefName).kind;
  if (kind === 'feature' || kind === 'incident') {
    return { ok: true, lines: [`landing vehicle: ${pr.headRefName} is a ${kind} branch; its ticket-table or INCIDENT-ticket rule is checked when it is enqueued.`] };
  }
  const verdict = vehicleVerdict({ pr: { ...pr, body: '' }, nowIso });
  if (verdict.allow) {
    if (trainArea(pr.headRefName)) {
      const trainVerdict = secondOpenTrainVerdict({ branch: pr.headRefName, prNumber: pr.number, isDraft: pr.isDraft === true, body: pr.body, openPullRequests });
      if (trainVerdict.reason === 'open_train_list_unreadable') {
        return { ok: false, code: 2, lines: [`check-pr-vehicle: could not verify open ${trainVerdict.area} trains; refusing to pass without the open-PR list.`] };
      }
      if (!trainVerdict.allow) {
        const conflict = trainVerdict.conflicts[0];
        return { ok: false, lines: [`landing-vehicle-check: #${pr.number ?? '?'} is a second open ${trainVerdict.area} train (other open train #${conflict.number}). Fold this PR into #${conflict.number}, or mark this PR draft. To proceed in parallel, add a non-empty "parallel-train: <reason>" line; the PR Doctor reports that exception to the Tech Lead.`] };
      }
      if (trainVerdict.reason === 'parallel_train_exception') {
        return { ok: true, lines: [`landing vehicle: ${pr.headRefName} uses a parallel-train exception; the PR Doctor will report it to the Tech Lead.`] };
      }
    }
    return { ok: true, lines: [`landing vehicle: ${pr.headRefName} is allowed (${verdict.reason}).`] };
  }
  return { ok: false, lines: [vehicleRefusalMessage({ repo, prNumber: pr.number ?? '?', verdict }), `  Branch name: ${SUFFIX_HINT}`] };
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

/** Reads the inputs from `env` and returns { code, lines[] }. */
export function runCheck(env = process.env, nowIso = new Date().toISOString(), { readPullRequests = readOpenPullRequests } = {}) {
  const head = String(env.PR_HEAD_REF ?? '').trim();
  if (!head) return { code: 2, lines: ['check-pr-vehicle: PR_HEAD_REF is not set; nothing to check (the job must run on a pull_request event).'] };
  const number = Number(env.PR_NUMBER);
  const validNumber = Number.isInteger(number) && number > 0 ? number : undefined;
  const area = trainArea(head);
  const isDraftValue = env.PR_IS_DRAFT;
  let openPullRequests;
  if (area && isDraftValue !== 'true' && isDraftValue !== 'false') return { code: 2, lines: ['check-pr-vehicle: PR_IS_DRAFT is not set to true or false; cannot safely count open trains.'] };
  if (area && isDraftValue === 'false') {
    if (!validNumber) return { code: 2, lines: ['check-pr-vehicle: PR_NUMBER is missing or invalid; cannot exclude the current PR from the open-train list.'] };
    const result = readPullRequests(env.GITHUB_REPOSITORY || '');
    if (!result?.ok) return { code: 2, lines: [`check-pr-vehicle: could not verify open ${area} trains: ${result?.error ?? 'open-PR reader returned no result'}. Refusing to pass.`] };
    openPullRequests = result.pullRequests;
  }
  const r = checkPrVehicle({
    pr: { headRefName: head, author: env.PR_AUTHOR ?? '', createdAt: env.PR_CREATED_AT ?? nowIso, number: validNumber, isDraft: isDraftValue === 'true', body: env.PR_BODY ?? '' },
    repo: env.GITHUB_REPOSITORY || '<repo>', nowIso, openPullRequests,
  });
  return { code: r.code ?? (r.ok ? 0 : 1), lines: r.lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, lines } = runCheck();
  for (const l of lines) (code === 0 ? console.log : console.error)(l);
  process.exit(code);
}
