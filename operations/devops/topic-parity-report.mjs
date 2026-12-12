// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2056: turn the scheduled topic.json parity run into a report: a job summary, and a small report.json that the alert job
// reads AS DATA. The message carries values read from the production topic.json, so it is untrusted text: it is stripped of
// control characters and ANSI, capped, and only ever written to a file; the alert job puts it in a code fence, never in a script.
//   node operations/devops/topic-parity-report.mjs <report.json>
//   env (all plain strings): FETCH_OUTCOME, INSTALL_OUTCOME, PARITY_OUTCOME (step outcomes), VITEST_LOG (path), DOCTORED ('true'/''),
//        TP_COMMIT, TP_BLOB, TP_SHA256, TP_BYTES (from the fetch step), GITHUB_STEP_SUMMARY (optional)
// kind: ok | difference | fetch_failed | check_failed. Always exits 0; the workflow's last step turns a non-ok kind into a red run.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MESSAGE_CAP = 3000;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Untrusted text -> plain, capped text. */
export function clean(text, cap = MESSAGE_CAP) {
  const t = String(text ?? '').replace(ANSI, '').replace(CONTROL, '');
  return t.length > cap ? `${t.slice(0, cap)}\n... (cut at ${cap} characters)` : t;
}

/** The lines of a vitest log that say what differs (Shared Lib's messages carry the path and both values). */
export function parityMessage(log) {
  const lines = clean(log, 400_000).split('\n');
  const hits = lines.filter((l) => /AssertionError|differ|path|expected|Error:|FAIL|vs built-in|AI_TRIAD_TOPIC_PARITY_PATH/i.test(l));
  const picked = (hits.length > 0 ? hits : lines.slice(-40)).slice(0, 60);
  return clean(picked.join('\n').trim() || '(the test run printed nothing)');
}

export function classify({ fetchOutcome, installOutcome, parityOutcome }) {
  if (fetchOutcome !== 'success') return 'fetch_failed';
  if (installOutcome !== 'success') return 'check_failed';
  if (parityOutcome === 'success') return 'ok';
  if (parityOutcome === 'failure') return 'difference';
  return 'check_failed';
}

export function buildReport(env, readLog = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '')) {
  const kind = classify({ fetchOutcome: env.FETCH_OUTCOME, installOutcome: env.INSTALL_OUTCOME, parityOutcome: env.PARITY_OUTCOME });
  const log = env.VITEST_LOG ? readLog(env.VITEST_LOG) : '';
  const message = kind === 'difference' ? parityMessage(log)
    : kind === 'fetch_failed' ? 'The fetch of topic.json from the data repository failed; see the fetch step. This is not a manifest difference.'
    : kind === 'check_failed' ? 'The parity check could not run (install or test runner failed); see the job log. This is not a manifest difference.'
    : '';
  return {
    kind,
    message,
    doctored: env.DOCTORED === 'true',
    commit: clean(env.TP_COMMIT, 80),
    blob: clean(env.TP_BLOB, 80),
    sha256: clean(env.TP_SHA256, 80),
    bytes: clean(env.TP_BYTES, 20),
  };
}

export function summaryMarkdown(r) {
  const fence = (t) => `\`\`\`text\n${t.replace(/`/g, "'")}\n\`\`\``;
  return [
    `### topic.json parity against production's file (t/2056): **${r.kind}**`,
    '',
    r.doctored ? '> **DOCTORED COPY (proof run).** The fetched file was edited in the runner before the check; the data repository was not touched.\n' : '',
    '| | |',
    '|---|---|',
    `| data repo commit | \`${r.commit || 'not read'}\` |`,
    `| topic.json blob id | \`${r.blob || 'not read'}\` |`,
    `| sha256 | \`${r.sha256 || 'not read'}\` |`,
    `| bytes | ${r.bytes || 'not read'} |`,
    '',
    r.message ? fence(r.message) : 'No difference from the built-in manifest and the hard-coded constants.',
    '',
  ].join('\n');
}

function main() {
  const out = process.argv[2];
  if (!out) {
    console.log('::error::topic-parity-report: usage: node topic-parity-report.mjs <report.json>');
    process.exit(2);
  }
  const report = buildReport(process.env);
  writeFileSync(out, JSON.stringify(report));
  const md = summaryMarkdown(report);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  if (report.kind !== 'ok') console.log(`::warning::topic-parity result: ${report.kind}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
