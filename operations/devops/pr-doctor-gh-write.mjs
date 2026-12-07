// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1498 (Security t/1495#5 conditions 1-3): the ONE place the PR doctor writes to GitHub. Every write is a call from a FIXED ALLOWLIST:
//   comment  a PR comment, with the REVIEWER-APP token (it cannot push or merge); the body must be a doctor template (carries the marker, no @mention)
//   rerun    `gh run rerun <id> --failed` with the USER's gh, only for a run of a required-check workflow (never a deploy or a writer)
//   enqueue  `node enqueue-pr.mjs <repo> <pr> --by=<id>` with the USER's gh; the head is RE-READ immediately before and must equal the head the
//            approval was read at (a moved head means no action); enqueue-pr's own refusals are final and returned, never retried
// enqueue-pr.mjs is called WITHOUT an expected head: acceptable, because its own head read and approval-at-head check close that gap (Quality t/1503#4 (7)).
// Anything else throws NotAllowed. There is no `gh pr merge`, no auto-merge mutation, no mutating `gh api`, no `git push` in the doctor's files:
// pr-doctor.test.mjs greps for them and fails the build. Nothing here reads or prints a token.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCTOR_MARKER, RERUN_ALLOWED_PATHS } from './pr-doctor-decide.mjs';

export const ALLOWED_KINDS = Object.freeze(['comment', 'rerun', 'enqueue']);
const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 1500;

export class NotAllowed extends Error {
  constructor(message) { super(message); this.name = 'NotAllowed'; }
}

const isPr = (n) => Number.isInteger(n) && n > 0;
const defaultGh = (args, env) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
const defaultNode = (args) => execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * `ghApp(args)` carries the reviewer-App token (comments only); `ghUser(args)` is the signed-in user's gh (rerun, head re-read); `node(args)` runs
 * enqueue-pr.mjs with the user's gh. All injectable. Returns { write(call), tokens } where `tokens` says which token each kind uses (for the log).
 */
export function createWriter({ repo, by, ghApp = defaultGh, ghUser = defaultGh, node = defaultNode, appIsUser = false }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new NotAllowed(`bad repo ${JSON.stringify(repo)}`);
  const tokens = { reads: appIsUser ? 'user' : 'app', comment: appIsUser ? 'user' : 'app', rerun: 'user', enqueue: 'user' };

  const write = (call) => {
    if (!call || !ALLOWED_KINDS.includes(call.kind)) throw new NotAllowed(`call kind ${JSON.stringify(call?.kind)} is not on the allowlist (${ALLOWED_KINDS.join(', ')})`);
    if (call.kind === 'comment') {
      const body = String(call.body ?? '');
      if (!isPr(call.pr)) throw new NotAllowed('comment: bad PR number');
      if (!body.includes(DOCTOR_MARKER)) throw new NotAllowed('comment: not a doctor template (no marker)');
      if (body.length > MAX_BODY) throw new NotAllowed('comment: body too long');
      if (/(^|[\s(])@[A-Za-z0-9_-]/.test(body)) throw new NotAllowed('comment: an @mention is not allowed');
      ghApp(['pr', 'comment', String(call.pr), '--repo', repo, '--body', body]);
      return { ok: true };
    }
    if (call.kind === 'rerun') {
      if (!Number.isInteger(call.runId) || call.runId <= 0) throw new NotAllowed('rerun: bad run id');
      // Security t/1503 (A): the caller's `call.path` is a claim, not evidence. Read the run's real workflow path from GitHub right before the
      // re-run (read-only, user gh) and check THAT. A failed or empty read means no re-run.
      let realPath;
      try { realPath = String(ghUser(['api', `repos/${repo}/actions/runs/${call.runId}`, '--jq', '.path'])).trim(); }
      catch (e) { return { ok: false, reason: `could not read the run's workflow path before the re-run: ${String(e.message).split('\n')[0].slice(0, 160)}` }; }
      if (!realPath) return { ok: false, reason: 'could not read the run\'s workflow path before the re-run (empty answer); no re-run' };
      if (!RERUN_ALLOWED_PATHS.includes(realPath)) throw new NotAllowed(`rerun: run ${call.runId} is workflow ${JSON.stringify(realPath)} (read from GitHub), which is not on the re-run allowlist (the four required checks only)`);
      try {
        ghUser(['run', 'rerun', String(call.runId), '--failed', '--repo', repo]);
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: `GitHub refused the re-run: ${String(e.stderr ?? e.message).split('\n')[0].slice(0, 200)}` };
      }
    }
    // enqueue: tested explicitly, never reached by fall-through, so a weakened ALLOWED_KINDS check above cannot turn an unknown kind into an enqueue (Quality t/1503#4 (4)).
    if (call.kind !== 'enqueue') throw new NotAllowed(`call kind ${JSON.stringify(call.kind)} has no handler`);
    if (!isPr(call.pr) || !/^[0-9a-f]{40}$/.test(call.expectedHead ?? '')) throw new NotAllowed('enqueue: needs a PR number and the full 40-hex head the approval was read at');
    let head;
    try { head = String(ghUser(['api', `repos/${repo}/pulls/${call.pr}`, '--jq', '.head.sha'])).trim(); }
    catch (e) { return { ok: false, reason: `could not re-read the head before enqueue: ${String(e.message).split('\n')[0].slice(0, 160)}` }; }
    if (head !== call.expectedHead) return { ok: false, headMoved: true, reason: `the head moved (${head.slice(0, 7)}, approval read at ${call.expectedHead.slice(0, 7)}); no action` };
    try {
      node([path.join(here, 'enqueue-pr.mjs'), repo, String(call.pr), `--by=${by}`]);
      return { ok: true };
    } catch (e) {
      // enqueue-pr's refusal (gate file, vehicle, hold, no approval at head) is FINAL: report it, never retry.
      return { ok: false, refused: true, reason: String(e.stderr ?? e.message).split('\n').find((l) => l.trim())?.slice(0, 240) ?? 'enqueue-pr refused' };
    }
  };
  return { write, tokens };
}
