// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1929: the IMPURE half of the `mutation-gate` workflow's report job. It reads the raw files the mutate job left (verify.out, verify.exit, meta.json, notes.txt), re-reads the PR head
// through the API (the head-moved guard), asks the PURE helper (mutation-gate-verdict.mjs) for the verdict, writes the artifact JSON, and posts ONE check run named `mutation-gate`
// on the head sha the run STARTED at. It runs from the BASE branch's checkout, never from the PR's own tree (the report job holds `checks: write`).
//
//   env: REPO (owner/name) PR (number) HEAD_START (40-hex) TOOLING_CHANGED ('true'|'false', from the resolve job) RAW_DIR OUT_DIR  [RUN_URL] [GH_TOKEN for gh]
//   raw files (all written by the mutate job, none trusted beyond being DATA): verify.out (verify.mjs's stdout+stderr), verify.exit (integer), meta.json {packetFound, packet, command, jobTimedOut},
//   notes.txt (optional: the equivalence notes a human committed next to the packet, copied verbatim)
//   Missing or unreadable raw files are NOT a pass: they become facts the helper refuses.
//   Exit 0 when the check run was posted, 1 when it could not be (the workflow step then fails loudly). The CHECK is the signal; this process never fails on a red verdict.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHA40, buildArtifact, decideVerdict, parseMutationOutput } from './mutation-gate-verdict.mjs';

export const CHECK_NAME = 'mutation-gate';

/** PURE (t/2050). The check name: `mutation-gate` for the label/synchronize run (the whole PR, the stable name), `mutation-gate / <packet basename>` for a dispatch, so several packets of one PR keep one check each. A missing or odd packet path falls back to the stable name. */
export function checkNameFor(eventName, packet) {
  if (eventName !== 'workflow_dispatch' || typeof packet !== 'string' || !packet) return CHECK_NAME;
  const base = packet.split(/[/\\]/).pop().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 100);
  return base ? `${CHECK_NAME} / ${base}` : CHECK_NAME;
}
export const MAX_RAW_BYTES = 4 * 1024 * 1024;
export const MAX_NOTES_BYTES = 64 * 1024;

const readText = (file, max, fsx) => {
  try {
    // open once and work on the descriptor: no check-then-use gap between the size check and the read (CodeQL js/file-system-race)
    const fd = fsx.openSync(file, 'r');
    try {
      const st = fsx.fstatSync(fd);
      if (!st.isFile() || st.size > max) return null;
      const buf = Buffer.alloc(st.size);
      let got = 0;
      while (got < st.size) {
        const n = fsx.readSync(fd, buf, got, st.size - got, got);
        if (n <= 0) break;
        got += n;
      }
      return buf.toString('utf8', 0, got);
    } finally { fsx.closeSync(fd); }
  } catch { return null; }
};

/** Impure (fs injectable). The raw account of the mutate job as facts for the helper; anything missing or unparseable stays missing. */
export function readRaw(dir, fsx = fs) {
  const out = readText(path.join(dir, 'verify.out'), MAX_RAW_BYTES, fsx);
  const exitText = readText(path.join(dir, 'verify.exit'), 64, fsx);
  const metaText = readText(path.join(dir, 'meta.json'), 64 * 1024, fsx);
  const notes = readText(path.join(dir, 'notes.txt'), MAX_NOTES_BYTES, fsx);
  let meta = null;
  try { meta = metaText === null ? null : JSON.parse(metaText); } catch { meta = null; }
  const exitCode = exitText !== null && /^\s*-?\d+\s*$/.test(exitText) ? Number(exitText.trim()) : null;
  return { out, exitCode, meta: meta && typeof meta === 'object' ? meta : null, notes: notes ?? '' };
}

/** PURE. The resolve job's TOOLING_CHANGED output: exactly 'true' or 'false', anything else (empty, missing) stays undefined and the verdict refuses it. */
export const toolingFlag = (v) => (v === 'true' ? true : v === 'false' ? false : undefined);

/** PURE. Facts for decideVerdict from the raw files and the two head reads. */
export function factsFrom(raw, headStart, headEnd, toolingEnv) {
  const parsed = parseMutationOutput(raw.out ?? '', raw.exitCode);
  const noResult = raw.out === null || raw.exitCode === null || raw.meta === null;   // the mutate job left nothing readable: it crashed, was cancelled, or timed out as a whole
  return {
    parsed,
    facts: {
      headAtStart: headStart, headAtEnd: headEnd,
      toolingChanged: toolingFlag(toolingEnv),
      exitCode: raw.exitCode ?? undefined,
      baselinePassed: !noResult && !parsed.notRun,
      killed: parsed.killed, hangKilled: parsed.hangKilled, survived: parsed.survived,
      // Quality p/119#284 (Lead p/233#1063): a mutant verify.mjs reports INVALID (the mutated text does not parse, so it was never judged) is NOT a kill and NOT a survivor: it is reported as errored and fails the run (fail closed;
      // verify.mjs itself only excludes it from the kill rate). Flip this one line if Quality agrees an INVALID mutant is only noise.
      errored: parsed.invalid, ambiguous: 0,
      timedOut: noResult ? true : Boolean(parsed.timedOut || raw.meta?.jobTimedOut === true),
      packetFound: raw.meta?.packetFound === true,
      noAccount: raw.out === null && raw.exitCode === null && raw.meta === null,   // t/2045: nothing at all was left by the mutate job (a run cancelled before it wrote anything)
      survivors: parsed.survivors, gateLine: parsed.gateLine || (parsed.errorLine ? parsed.errorLine.slice(0, 300) : ''),
      target: typeof raw.meta?.packet === 'string' ? raw.meta.packet : undefined,
      equivalenceNotes: raw.notes,
    },
  };
}

const defaultGh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 1 << 26, stdio: ['pipe', 'pipe', 'pipe'] });

/** The head sha of the PR NOW; null when it cannot be read (the helper then refuses to pass). */
export function readHeadNow(repo, pr, gh = defaultGh) {
  try {
    const v = JSON.parse(gh(['api', `repos/${repo}/pulls/${pr}`, '--jq', '{sha: .head.sha}']));
    return typeof v.sha === 'string' && SHA40.test(v.sha) ? v.sha : null;
  } catch { return null; }
}

/** Posts the check run on `headStart` (the sha that was judged), conclusion and text from the verdict. */
export function postCheck({ repo, headStart, verdict, runUrl, name = CHECK_NAME, gh = defaultGh }) {
  const body = { name, head_sha: headStart, status: 'completed', conclusion: verdict.conclusion, output: { title: verdict.title.slice(0, 250), summary: verdict.summary } };
  if (runUrl) body.details_url = runUrl;
  gh(['api', '-X', 'POST', `repos/${repo}/check-runs`, '--input', '-'], JSON.stringify(body));
}

export function run(env, { fsx = fs, gh = defaultGh, log = console.log, errLog = console.error } = {}) {
  const repo = env.REPO; const pr = env.PR; const headStart = env.HEAD_START;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !/^\d+$/.test(pr ?? '') || !SHA40.test(headStart ?? '')) { errLog('mutation-gate-report: REPO, PR and a 40-hex HEAD_START are required'); return 1; }
  const raw = readRaw(env.RAW_DIR ?? '', fsx);
  const headEnd = readHeadNow(repo, pr, gh);
  const { parsed, facts } = factsFrom(raw, headStart, headEnd, env.TOOLING_CHANGED);
  const verdict = decideVerdict(facts);
  const artifact = buildArtifact({ headSha: headStart, command: raw.meta?.command ?? '', parsed, equivalenceNotes: raw.notes, verdict, errored: parsed.lists.invalid });
  try {
    fsx.mkdirSync(env.OUT_DIR, { recursive: true });
    fsx.writeFileSync(path.join(env.OUT_DIR, 'survivors.json'), JSON.stringify(artifact, null, 2));
    fsx.writeFileSync(path.join(env.OUT_DIR, 'verdict.json'), JSON.stringify({ head_sha: headStart, head_at_end: headEnd, ...verdict }, null, 2));
  } catch (e) { errLog(`mutation-gate-report: could not write the artifact (${e.message})`); }
  const name = checkNameFor(env.EVENT_NAME, env.PACKET);
  try { postCheck({ repo, headStart, verdict, runUrl: env.RUN_URL, name, gh }); } catch (e) { errLog(`mutation-gate-report: could not post the check run (${String(e.stderr || e.message).split('\n')[0]})`); return 1; }
  log(`mutation-gate-report: ${name} on ${headStart.slice(0, 9)}: ${verdict.conclusion}: ${verdict.title}`);
  // t/2050: the check is posted and the artifact written; a FAILURE verdict now makes the run red too (exit 1). success, neutral (stale, superseded) stay 0.
  return verdict.conclusion === 'failure' ? 1 : 0;
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) process.exit(run(process.env));
