// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1126: fail fast on a head branch that is not a landing vehicle, when the PR is opened, not when
// enqueue-pr refuses it (renaming a head branch closes the PR; #5865 and #5874 lost a review round to a
// `-pm` suffix). A NON-required CI job runs this on pull_request. It calls the same vehicleVerdict and
// the same vehicleRefusalMessage enqueue-pr uses, so the two cannot disagree on a branch name.
//
// What it checks: the BRANCH NAME only. A feat/ or incident/ branch passes here (their further rules,
// the ticket table and an open INCIDENT ticket, need the PR body and the ticket daemon and stay at
// enqueue time). A Dependabot PR passes. Everything else must be train/<area>-YYYYMMDD[x] (one optional
// lowercase letter), docs/weekly-YYYY-WW or an automated re-pin, or the job fails.
//
// Inputs come from the environment, set from the event by the workflow (never interpolated into a shell):
//   PR_HEAD_REF (required), PR_AUTHOR, PR_NUMBER, PR_CREATED_AT, GITHUB_REPOSITORY.
// Exit 0 allowed, 1 refused, 2 the check could not run (a missing PR_HEAD_REF).

import { pathToFileURL } from 'node:url';
import { classifyBranch, vehicleRefusalMessage, vehicleVerdict } from './landing-vehicle.mjs';

const SUFFIX_HINT = 'The suffix after the date is ONE optional lowercase letter (train/devops-20261204b); `-pm`, `-am` and the like are not accepted. ' +
  'Renaming a head branch closes the PR, so open the PR from a correctly named branch.';

/** PURE. { ok, lines[] } for a PR's head branch. `pr`: { headRefName, author, createdAt, number }. */
export function checkPrVehicle({ pr, repo = '<repo>', nowIso = new Date().toISOString() }) {
  const kind = classifyBranch(pr.headRefName).kind;
  if (kind === 'feature' || kind === 'incident') {
    return { ok: true, lines: [`landing vehicle: ${pr.headRefName} is a ${kind} branch; its ticket-table or INCIDENT-ticket rule is checked when it is enqueued.`] };
  }
  const verdict = vehicleVerdict({ pr: { ...pr, body: '' }, nowIso });
  if (verdict.allow) return { ok: true, lines: [`landing vehicle: ${pr.headRefName} is allowed (${verdict.reason}).`] };
  return { ok: false, lines: [vehicleRefusalMessage({ repo, prNumber: pr.number ?? '?', verdict }), `  Branch name: ${SUFFIX_HINT}`] };
}

/** Reads the inputs from `env` and returns { code, lines[] }. */
export function runCheck(env = process.env, nowIso = new Date().toISOString()) {
  const head = String(env.PR_HEAD_REF ?? '').trim();
  if (!head) return { code: 2, lines: ['check-pr-vehicle: PR_HEAD_REF is not set; nothing to check (the job must run on a pull_request event).'] };
  const number = Number(env.PR_NUMBER);
  const r = checkPrVehicle({
    pr: { headRefName: head, author: env.PR_AUTHOR ?? '', createdAt: env.PR_CREATED_AT ?? nowIso, number: Number.isInteger(number) && number > 0 ? number : undefined },
    repo: env.GITHUB_REPOSITORY || '<repo>', nowIso,
  });
  return { code: r.ok ? 0 : 1, lines: r.lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, lines } = runCheck();
  for (const l of lines) (code === 0 ? console.log : console.error)(l);
  process.exit(code);
}
