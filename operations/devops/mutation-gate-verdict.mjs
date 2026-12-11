// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1929 (PI ask t/1928; design t/1928#2; Quality's needs t/1930#2): the PURE half of the `mutation-gate` workflow (.github/workflows/mutation-gate.yml). The workflow runs
// `node operations/devops/refactorer/verify.mjs <packet.json> --mutation` (or, later, a reviewed script from operations/devops/mutation-scripts/) on a GitHub-hosted runner at EXACTLY
// a PR's head sha, then posts ONE check run `mutation-gate` on that sha plus an artifact. THIS FILE decides what that check says and what the artifact JSON holds: facts in, verdict
// out, so the fail-closed logic is tested outside YAML. The job NEVER classifies a survivor: an equivalence-notes file a human committed is copied VERBATIM into the summary.
//
// FAIL CLOSED, head-bound. `success` needs ALL of: the head did not move while the job ran, the packet was found, the BASELINE test run passed before any mutant (a missing
// node_modules, a vitest or Pester environment error is "not run", never "zero survivors"), the gate exited 0, nothing timed out or errored, no mutant matched more than once without a
// line pin, and at least one mutant was KILLED (a hang that was killed by the timeout is reported as killed(hang) SEPARATELY and does not count toward that one). Everything else is
// `failure`, EXCEPT one case: the PR head moved between the start and the end of the run with nothing else wrong: `neutral` (stale), naming both shas, never `success`. A failure is never
// turned into neutral by a moved head (a crash is reported as a crash). The check is advisory (not a required check): Quality still decides the stamp, reading it.
//
//   decideVerdict(facts) -> { conclusion: 'success' | 'failure' | 'neutral', title, summary }
//   facts: { headAtStart, headAtEnd, toolingChanged, exitCode, baselinePassed, killed, hangKilled, survived, errored, ambiguous, timedOut, packetFound,
//            survivors?: string[], gateLine?: string, target?: string, equivalenceNotes?: string }
//   parseMutationOutput(text, exitCode) -> { killed, hangKilled, survived, invalid, timedOut, notRun, gateLine, errorLine, lists }   (reads verify.mjs's own output)
//   buildArtifact({ headSha, command, parsed, equivalenceNotes, verdict }) -> the JSON the artifact carries (head_sha, killed, survived, errored, timed_out lists, ...)

export const SHA40 = /^[0-9a-f]{40}$/;
export const MAX_SURVIVORS_IN_SUMMARY = 25;
export const MAX_NOTES_CHARS = 8000;
export const MAX_SUMMARY_CHARS = 60000;   // a check run's summary may be 65535 characters: stay well under

const isCount = (n) => Number.isInteger(n) && n >= 0;
const short = (s) => (typeof s === 'string' && SHA40.test(s) ? s.slice(0, 9) : JSON.stringify(s));
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

/**
 * PURE. Reads verify.mjs's --mutation output: the gate line, the per-mutant lines (`  #3 C1 line 41 KILLED (first failing test)`) and the survivor lines
 * (`SURVIVED #3 C1 line 41: \`before\` -> \`after\``). A KILLED mutant whose reason starts with `timeout` is a HANG kill: counted apart. Unparseable text gives zero counts, which the
 * verdict then refuses. `notRun` = the gate did not reach its verdict (a non-zero exit and no PASS/FAIL/UNKNOWN line: verify.mjs printed `ERROR: ...`, for instance the packet's tests
 * do not pass on the unmutated original, or the environment is broken).
 */
export function parseMutationOutput(text, exitCode = null) {
  const clean = String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean.split(/\r?\n/);
  const gateLine = lines.find((l) => /^(PASS|FAIL|UNKNOWN|TIMEOUT)\b/.test(l.trim()))?.trim() ?? '';
  const errorLine = lines.find((l) => /^ERROR:/.test(l.trim()))?.trim() ?? '';
  const lists = { killed: [], hangKilled: [], survived: [], invalid: [] };
  const byId = new Map();
  for (const l of lines) {
    const per = /^\s*#(\d+)\s+(\S+)\s+line\s+(\d+)\s+(KILLED|SURVIVED|INVALID)\b(?:\s+\((.*)\))?\s*$/.exec(l);
    if (per) {
      const m = { id: Number(per[1]), operator: per[2], line: Number(per[3]), first: per[5] ?? null };
      byId.set(m.id, m);
      if (per[4] === 'KILLED') (/^timeout\b/.test(m.first ?? '') ? lists.hangKilled : lists.killed).push(m);
      else if (per[4] === 'SURVIVED') lists.survived.push(m);
      else lists.invalid.push(m);
    }
    const sv = /^\s*SURVIVED\s+#(\d+)\s+(\S+)\s+line\s+(\d+):\s*`(.*)`\s*->\s*`(.*)`\s*$/.exec(l);
    if (sv) { const m = byId.get(Number(sv[1])); if (m) { m.before = sv[4]; m.after = sv[5]; } }
  }
  const noVerdict = !gateLine;
  const timedOut = /^(UNKNOWN|TIMEOUT)\b/.test(gateLine) || /mutation=timeout/.test(gateLine);
  const notRun = (exitCode !== 0 && noVerdict) || Boolean(errorLine && noVerdict);
  return { killed: lists.killed.length, hangKilled: lists.hangKilled.length, survived: lists.survived.length, invalid: lists.invalid.length, timedOut, notRun, gateLine, errorLine, lists,
    survivors: lists.survived.map((m) => `#${m.id} ${m.operator} line ${m.line}${m.before !== undefined ? `: \`${m.before}\` -> \`${m.after}\`` : ''}`) };
}

/** PURE. The artifact JSON (survivors.json): head-bound, with every list Quality asked for (t/1930#2). `errored` is the not-run/ambiguous account; nothing here is classified. */
export function buildArtifact({ headSha, command = '', parsed, equivalenceNotes = '', verdict, errored = [], ambiguous = [] } = {}) {
  return {
    head_sha: SHA40.test(headSha ?? '') ? headSha : null,
    test_command: String(command),
    conclusion: verdict?.conclusion ?? null,
    killed: parsed?.lists?.killed ?? [],
    killed_hang: parsed?.lists?.hangKilled ?? [],
    survived: parsed?.lists?.survived ?? [],
    errored,
    ambiguous,
    timed_out: parsed?.timedOut ? [{ gate: parsed.gateLine || null }] : [],
    not_run: Boolean(parsed?.notRun),
    equivalence_notes: String(equivalenceNotes ?? ''),
  };
}

function body(f, lines) {
  const survivors = Array.isArray(f.survivors) ? f.survivors : [];
  const shown = survivors.slice(0, MAX_SURVIVORS_IN_SUMMARY).map((s) => `- ${clip(s, 400)}`);
  const more = survivors.length > shown.length ? [`- … ${survivors.length - shown.length} more survivor(s) in the artifact (survivors.json)`] : [];
  const parts = [...lines];
  if (f.gateLine) parts.push('', `Gate: \`${clip(f.gateLine, 400)}\``);
  if (shown.length) parts.push('', 'Survivors:', ...shown, ...more);
  // a fence LONGER than any backtick run in the notes, so a note that contains ``` cannot close it and turn the rest into live markdown (Security p/275#135)
  const longestRun = Math.max(0, ...(String(f.equivalenceNotes ?? '').match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  if (typeof f.equivalenceNotes === 'string' && f.equivalenceNotes.trim() !== '') parts.push('', 'Equivalence notes (committed by a human next to the packet, copied VERBATIM; this job never classifies):', '', fence, clip(f.equivalenceNotes, MAX_NOTES_CHARS), fence);
  return clip(parts.join('\n'), MAX_SUMMARY_CHARS);
}

/** PURE. Facts in, verdict out. See the header for the rules; the first rule that applies wins, in this order. */
export function decideVerdict(facts) {
  const f = facts && typeof facts === 'object' ? facts : {};
  const fail = (title, ...lines) => ({ conclusion: 'failure', title, summary: body(f, lines) });
  if (!SHA40.test(f.headAtStart ?? '')) return fail('mutation-gate: the head at the start was not read', `headAtStart is ${JSON.stringify(f.headAtStart ?? null)}, not a 40-hex sha, so this run cannot be bound to a head. Nothing was proven.`);
  // TRUST BOUNDARY (Lead p/233#1058): the mutate job runs the PR's OWN gate tooling (verify.mjs, mutation.mjs) and the report trusts the raw account that code wrote, so a PR that changes the tooling
  // could forge `killed`. The workflow reads the PR's changed files: operations/devops/refactorer/**, mutation-gate.yml and operations/devops/mutation-gate-** set toolingChanged=true. Only an explicit
  // `false` is trusted: true, missing or unreadable is a failure.
  if (f.toolingChanged === true) return fail('mutation-gate: the PR changes the gate tooling, this result cannot be trusted', `The PR changes the mutation gate's own tooling (operations/devops/refactorer/, the mutation-gate workflow or its helpers), so the code that produced a result is the code under review. Run the gate from the BASE by hand.`);
  if (f.toolingChanged !== false) return fail('mutation-gate: could not tell whether the PR changes the gate tooling', `toolingChanged is ${JSON.stringify(f.toolingChanged ?? null)}, not an explicit false: the changed-file list was not read, so the result cannot be trusted.`);
  // t/2045: a run cancelled by a newer push (concurrency cancel-in-progress) leaves NO raw account at all; reporting it as 'the packet was not found' on the superseded head is wrong wording on an obsolete sha.
  // Only a TOTAL absence of the account (noAccount) with the PR head now READ and DIFFERENT is superseded (neutral). The same absence on the current head, or a head that could not be read, stays a failure: nothing was proven.
  if (f.noAccount === true && SHA40.test(f.headAtEnd ?? '') && f.headAtEnd !== f.headAtStart) return { conclusion: 'neutral', title: 'mutation-gate: SUPERSEDED (a newer push moved the PR head; this run left no result)', summary: body(f, [`This run was for ${f.headAtStart}, but the PR head is now ${f.headAtEnd} and the run left no account (it was cancelled by the newer push, or died before writing one). It says nothing about ${short(f.headAtStart)} and nothing was proven for it; the result that counts is the check on ${short(f.headAtEnd)}.`]) };
  if (f.packetFound !== true) return fail('mutation-gate: the packet was not found', `No packet or script to run at ${short(f.headAtStart)}${f.target ? ` (${clip(f.target, 200)})` : ''}. Nothing was proven.`);
  if (f.baselinePassed !== true) return fail('mutation-gate: NOT RUN (the baseline did not pass)', `The packet's tests did not pass on the UNMUTATED code at ${short(f.headAtStart)}, or the environment is broken (no node_modules, a vitest or Pester error). No mutant was judged: this is "not run", never "zero survivors".`);
  if (f.timedOut !== false) return fail('mutation-gate: timed out or did not finish', `The gate did not finish inside its time limit at ${short(f.headAtStart)} (timedOut=${JSON.stringify(f.timedOut ?? null)}), so no verdict. A timeout is never a pass.`);
  if (!Number.isInteger(f.exitCode)) return fail('mutation-gate: no exit code', `The gate's exit code was not read (${JSON.stringify(f.exitCode ?? null)}). A run that cannot say how it ended is not a pass.`);
  if (f.exitCode === 2) return fail('mutation-gate: UNKNOWN (the gate ran out of time or could not judge)', `verify.mjs exited 2 (UNKNOWN) at ${short(f.headAtStart)}. No percentage is guessed.`);
  if (f.exitCode !== 0) return fail(`mutation-gate: FAIL (exit ${f.exitCode})`, `The gate exited ${f.exitCode} at ${short(f.headAtStart)}: ${isCount(f.killed) && isCount(f.survived) ? `${f.killed} killed, ${f.survived} survived` : 'counts unreadable'}. Below the bar, or the run crashed.`);
  if (!isCount(f.killed) || !isCount(f.survived) || !isCount(f.hangKilled ?? 0) || !isCount(f.errored ?? 0) || !isCount(f.ambiguous ?? 0)) return fail('mutation-gate: the mutant counts were not read', `Exit 0 but the counts are not counts (killed=${JSON.stringify(f.killed ?? null)} survived=${JSON.stringify(f.survived ?? null)} hangKilled=${JSON.stringify(f.hangKilled ?? 0)} errored=${JSON.stringify(f.errored ?? 0)} ambiguous=${JSON.stringify(f.ambiguous ?? 0)}). A clean exit without counts is not a pass.`);
  if ((f.errored ?? 0) > 0) return fail('mutation-gate: mutants ERRORED or INVALID', `${f.errored} mutant(s) errored or were INVALID (the mutated text did not parse, the test command could not start or the harness failed): such a mutant is not a kill and not a survivor, so the run proves nothing about it.`);
  if ((f.ambiguous ?? 0) > 0) return fail('mutation-gate: a mutant matched more than once', `${f.ambiguous} mutant(s) matched more than one place without a line pin, or matched nowhere: the change may have hit the wrong occurrence, which reads as a pass. Pin the line.`);
  if (f.killed < 1) return fail('mutation-gate: zero mutants killed', `Exit 0 but ${f.killed} mutant(s) killed outright (${f.hangKilled ?? 0} killed by a hang, ${f.survived} survived): a run that killed nothing proves nothing. A hang kill is reported apart and does not count as a kill here.`);
  if (!SHA40.test(f.headAtEnd ?? '')) return fail('mutation-gate: the head at the end was not read', `headAtEnd is ${JSON.stringify(f.headAtEnd ?? null)}: the run cannot say the head stayed put, so it is not a pass.`);
  const counts = `${f.killed} killed, ${f.hangKilled ?? 0} killed by a hang (reported apart), ${f.survived} survived`;
  if (f.headAtEnd !== f.headAtStart) {
    return { conclusion: 'neutral', title: 'mutation-gate: STALE (the PR head moved while it ran)', summary: body(f, [`The gate ran at ${f.headAtStart} but the PR head is now ${f.headAtEnd}. This result describes the old head only and is NOT a verdict on the current one. Re-run the gate (re-apply the label or dispatch again) at ${short(f.headAtEnd)}.`, `At the old head: ${counts}.`]) };
  }
  return { conclusion: 'success', title: `mutation-gate: ${f.killed} killed, ${f.survived} survived`, summary: body(f, [`The gate passed at ${f.headAtStart}: ${counts} (the bar is applied by verify.mjs; the survivors are listed for the reviewer). The head did not move while it ran.`]) };
}
