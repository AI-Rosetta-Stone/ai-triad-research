// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1929: the verdict helper of the mutation-gate workflow. One failing arm per fail-closed rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideVerdict, parseMutationOutput, buildArtifact, SHA40, MAX_SURVIVORS_IN_SUMMARY, MAX_SUMMARY_CHARS, MAX_NOTES_CHARS } from './mutation-gate-verdict.mjs';

const H1 = 'a'.repeat(40); const H2 = 'b'.repeat(40);
const good = (over = {}) => ({ headAtStart: H1, headAtEnd: H1, toolingChanged: false, exitCode: 0, baselinePassed: true, killed: 9, hangKilled: 0, survived: 1, errored: 0, ambiguous: 0, timedOut: false, packetFound: true, ...over });

test('success only on the full clean case, and it says so with the head and the counts', () => {
  const v = decideVerdict(good());
  assert.equal(v.conclusion, 'success');
  assert.match(v.title, /9 killed, 1 survived/); assert.match(v.summary, new RegExp(H1)); assert.match(v.summary, /head did not move/);
});

test('every rule fails closed: no case other than the clean one is success', () => {
  const cases = [
    ['headAtStart missing', { headAtStart: undefined }, /head at the start was not read/],
    ['headAtStart short sha', { headAtStart: 'abc1234' }, /head at the start was not read/],
    ['headAtStart upper-case', { headAtStart: 'A'.repeat(40) }, /head at the start was not read/],
    ['the PR changes the gate tooling', { toolingChanged: true }, /changes the gate tooling, this result cannot be trusted/],
    ['tooling status unknown (missing)', { toolingChanged: undefined }, /could not tell whether the PR changes the gate tooling/],
    ['tooling status not a boolean', { toolingChanged: 'false' }, /could not tell whether/],
    ['tooling status null', { toolingChanged: null }, /could not tell whether/],
    ['packet not found', { packetFound: false }, /packet was not found/],
    ['packet found is not a boolean true', { packetFound: 'yes' }, /packet was not found/],
    ['baseline did not pass', { baselinePassed: false }, /NOT RUN \(the baseline did not pass\)/],
    ['baseline unknown', { baselinePassed: undefined }, /NOT RUN/],
    ['timed out', { timedOut: true }, /timed out/],
    ['timedOut not stated', { timedOut: undefined }, /timed out/],
    ['exit code missing', { exitCode: undefined }, /no exit code/],
    ['exit code a string', { exitCode: '0' }, /no exit code/],
    ['exit 2 (UNKNOWN)', { exitCode: 2 }, /UNKNOWN/],
    ['exit 1 (gate FAIL)', { exitCode: 1 }, /FAIL \(exit 1\)/],
    ['exit 137 (killed)', { exitCode: 137 }, /exit 137/],
    ['killed is not a count', { killed: '9' }, /counts were not read/],
    ['survived negative', { survived: -1 }, /counts were not read/],
    ['survived missing', { survived: undefined }, /counts were not read/],
    ['hangKilled fractional', { hangKilled: 1.5 }, /counts were not read/],
    ['errored NaN', { errored: NaN }, /counts were not read/],
    ['errored a string', { errored: '3' }, /counts were not read/],
    ['errored negative', { errored: -1 }, /counts were not read/],
    ['errored fractional', { errored: 1.5 }, /counts were not read/],
    ['ambiguous a string', { ambiguous: '1' }, /counts were not read/],
    ['ambiguous NaN', { ambiguous: NaN }, /counts were not read/],
    ['errored mutants', { errored: 2 }, /mutants ERRORED/],
    ['an ambiguous mutant', { ambiguous: 1 }, /matched more than once/],
    ['zero killed', { killed: 0, survived: 0 }, /zero mutants killed/],
    ['zero killed but many hang-killed', { killed: 0, hangKilled: 12, survived: 0 }, /zero mutants killed/],
    ['headAtEnd missing', { headAtEnd: undefined }, /head at the end was not read/],
    ['headAtEnd short', { headAtEnd: 'abc' }, /head at the end was not read/],
  ];
  for (const [name, over, re] of cases) {
    const v = decideVerdict(good(over));
    assert.equal(v.conclusion, 'failure', `${name}: ${v.title}`);
    assert.match(`${v.title}\n${v.summary}`, re, name);
  }
  for (const bad of [null, undefined, 5, 'x', []]) assert.equal(decideVerdict(bad).conclusion, 'failure', `facts ${JSON.stringify(bad)}`);
  assert.equal(decideVerdict({}).conclusion, 'failure');
});

test('a MOVED head with nothing else wrong is neutral/stale, naming BOTH shas, never success', () => {
  const v = decideVerdict(good({ headAtEnd: H2 }));
  assert.equal(v.conclusion, 'neutral');
  assert.match(v.title, /STALE/); assert.ok(v.summary.includes(H1) && v.summary.includes(H2));
  assert.match(v.summary, /NOT a verdict on the current one/); assert.match(v.summary, /9 killed/);
});

test('a moved head NEVER turns a failure into neutral: a crash at a moved head is still a failure', () => {
  for (const over of [{ toolingChanged: true }, { exitCode: 1 }, { exitCode: 2 }, { timedOut: true }, { killed: 0, survived: 0 }, { packetFound: false }, { baselinePassed: false }, { errored: 1 }, { ambiguous: 1 }]) {
    assert.equal(decideVerdict(good({ headAtEnd: H2, ...over })).conclusion, 'failure', JSON.stringify(over));
  }
});

test('the hang kill is reported APART and does not count as a kill: 9 hang kills + 1 kill is success only by the 1 real kill, and the title says what it is', () => {
  const v = decideVerdict(good({ killed: 1, hangKilled: 9, survived: 0 }));
  assert.equal(v.conclusion, 'success');
  assert.match(v.summary, /1 killed, 9 killed by a hang \(reported apart\), 0 survived/);
});

test('survivors are listed, capped, and the cap says how many are only in the artifact', () => {
  const survivors = Array.from({ length: MAX_SURVIVORS_IN_SUMMARY + 7 }, (_, i) => `#${i} C1 line ${i}: \`a\` -> \`b\``);
  const v = decideVerdict(good({ survivors, gateLine: 'PASS mutation=9/10 (90%)' }));
  assert.equal((v.summary.match(/^- #/gm) ?? []).length, MAX_SURVIVORS_IN_SUMMARY);
  assert.match(v.summary, /… 7 more survivor\(s\) in the artifact/); assert.match(v.summary, /Gate: `PASS mutation=9\/10 \(90%\)`/);
  assert.ok(v.summary.length <= MAX_SUMMARY_CHARS);
  assert.ok(decideVerdict(good({ survivors: ['x'.repeat(100000)] })).summary.length <= MAX_SUMMARY_CHARS, 'one huge survivor line cannot blow the check run limit');
});

test('equivalence notes are copied VERBATIM into the summary (in every conclusion), clipped, and never interpreted; none means no section', () => {
  const notes = 'src/a.ts:41 C1: equivalent: the guard is redundant (x is always set above)\nsrc/a.ts:50 O1: open';
  for (const over of [{}, { headAtEnd: H2 }, { exitCode: 1 }]) {
    const v = decideVerdict(good({ equivalenceNotes: notes, ...over }));
    assert.ok(v.summary.includes(notes), JSON.stringify(over)); assert.match(v.summary, /copied VERBATIM; this job never classifies/);
  }
  assert.doesNotMatch(decideVerdict(good()).summary, /Equivalence notes/);
  assert.doesNotMatch(decideVerdict(good({ equivalenceNotes: '   \n' })).summary, /Equivalence notes/);
  const long = decideVerdict(good({ equivalenceNotes: 'n'.repeat(MAX_NOTES_CHARS * 3) }));
  assert.ok(long.summary.length < MAX_NOTES_CHARS + 2000);
});

test('the notes fence is LONGER than any backtick run inside the notes, so the notes can never close it', () => {
  const plain = decideVerdict(good({ equivalenceNotes: 'a plain note' })).summary;
  assert.match(plain, /\n```\na plain note\n```/);
  const evil = 'x\n```\n# a heading that must stay inside the block\n````\ny';
  const v = decideVerdict(good({ equivalenceNotes: evil })).summary;
  assert.match(v, /\n`````\nx\n```\n# a heading[\s\S]*\ny\n`````/, 'a 5-backtick fence around notes whose longest run is 4');
  assert.equal((v.match(/^`{5}$/gm) ?? []).length, 2);
});

const OUT = [
  'PASS mutation=2/3 (67%) valid=3 invalid=1 bar=80% min=5 base=12s bands=4/4',
  '  #1 C1 line 41 KILLED (first failing test)',
  '  #2 S1 line 44 KILLED (timeout (the unmutated run finished inside the same timeout))',
  '  #3 R1 line 50 SURVIVED',
  '  #4 O1 line 51 INVALID',
  'SURVIVED #3 R1 line 50: `return a` -> `return null`',
  'mutants: 4 run of 4 sites (cap 20); skipped operators (no site): E1',
].join('\n');

test('parseMutationOutput reads verify.mjs\'s own output: counts, the hang kill apart, the survivor with its before and after, the gate line', () => {
  const p = parseMutationOutput(OUT, 0);
  assert.equal(p.killed, 1); assert.equal(p.hangKilled, 1); assert.equal(p.survived, 1); assert.equal(p.invalid, 1);
  assert.equal(p.timedOut, false); assert.equal(p.notRun, false);
  assert.match(p.gateLine, /^PASS mutation=2\/3/);
  assert.deepEqual(p.lists.survived, [{ id: 3, operator: 'R1', line: 50, first: null, before: 'return a', after: 'return null' }]);
  assert.deepEqual(p.survivors, ['#3 R1 line 50: `return a` -> `return null`']);
  assert.equal(p.lists.hangKilled[0].id, 2);
  assert.equal(parseMutationOutput(`\x1b[32m${OUT}\x1b[0m`, 0).killed, 1, 'colour codes are stripped');
});

test('parseMutationOutput strips ANSI colour from EVERY line: coloured per-mutant, survivor and gate lines count exactly like plain ones (Quality p/262#169)', () => {
  const E = String.fromCharCode(27);
  const paint = (l) => l.replace(/^(\s*)(#\d+ \S+ line \d+ )(KILLED|SURVIVED|INVALID)/, (m, sp, mid, w) => `${sp}${E}[90m${mid}${E}[0m${E}[3${w === 'KILLED' ? 2 : 1}m${w}${E}[0m`).replace(/^(\s*)(SURVIVED) (#\d+)/, (m, sp, w, id) => `${sp}${E}[31m${w}${E}[0m ${id}`).replace(/^(PASS|FAIL)/, (m) => `${E}[32m${m}${E}[0m`);
  const colored = OUT.split('\n').map(paint).join('\n');
  assert.notEqual(colored, OUT); assert.ok(colored.includes(E), 'the fixture really carries colour codes');
  const p = parseMutationOutput(colored, 0);
  assert.deepEqual([p.killed, p.hangKilled, p.survived, p.invalid], [1, 1, 1, 1]);
  assert.match(p.gateLine, /^PASS mutation=2\/3/); assert.deepEqual(p.survivors, ['#3 R1 line 50: `return a` -> `return null`']);
  assert.equal(p.lists.survived[0].before, 'return a');
});

test('parseMutationOutput: an UNKNOWN or TIMEOUT gate line is timedOut; an ERROR with no gate line is NOT RUN (baseline or environment), never zero survivors; empty text parses to nothing', () => {
  assert.equal(parseMutationOutput('UNKNOWN mutation=timeout (3 of 9 mutants run inside the 10 minute cap)', 2).timedOut, true);
  assert.equal(parseMutationOutput('TIMEOUT after 900 s: mutation=timeout (...)', 2).timedOut, true);
  const nr = parseMutationOutput('ERROR: Goal: ... the packet\'s tests do not pass on the unmutated original', 2);
  assert.equal(nr.notRun, true); assert.equal(nr.timedOut, false); assert.match(nr.errorLine, /^ERROR:/);
  assert.equal(parseMutationOutput('', 1).notRun, true); assert.equal(parseMutationOutput(undefined, 0).killed, 0);
  assert.equal(parseMutationOutput(OUT, 0).notRun, false, 'a gate line means the gate reached its verdict');
  assert.equal(parseMutationOutput('FAIL mutation=2/9 (22%) valid=9', 1).notRun, false, 'a gate FAIL is a verdict, not a not-run');
});

test('the artifact carries head_sha (40-hex or null), every list Quality asked for, the test command and the notes verbatim', () => {
  const parsed = parseMutationOutput(OUT, 0);
  const v = decideVerdict(good({ killed: parsed.killed, hangKilled: parsed.hangKilled, survived: parsed.survived }));
  const a = buildArtifact({ headSha: H1, command: 'pnpm vitest run x', parsed, equivalenceNotes: 'a.ts:50 R1: open', verdict: v });
  assert.equal(a.head_sha, H1); assert.equal(a.test_command, 'pnpm vitest run x'); assert.equal(a.conclusion, 'success');
  assert.equal(a.killed.length, 1); assert.equal(a.killed_hang.length, 1); assert.equal(a.survived[0].before, 'return a');
  assert.deepEqual(a.errored, []); assert.deepEqual(a.timed_out, []); assert.equal(a.not_run, false); assert.equal(a.equivalence_notes, 'a.ts:50 R1: open');
  assert.equal(buildArtifact({ headSha: 'abc' }).head_sha, null, 'a short sha is not a head');
  const to = buildArtifact({ headSha: H1, parsed: parseMutationOutput('UNKNOWN mutation=timeout (x)', 2) });
  assert.equal(to.timed_out.length, 1); assert.equal(to.timed_out[0].gate.startsWith('UNKNOWN'), true);
  assert.equal(buildArtifact({ headSha: H1, parsed: parseMutationOutput('ERROR: boom', 2) }).not_run, true);
  assert.equal(buildArtifact().conclusion, null);
});

test('SHA40 is exactly 40 lower-case hex', () => {
  assert.ok(SHA40.test(H1)); assert.ok(!SHA40.test(H1 + 'a')); assert.ok(!SHA40.test(H1.slice(1))); assert.ok(!SHA40.test('G'.repeat(40)));
});

// t/2045: a run cancelled by a newer push leaves no account at all; on the SUPERSEDED head that is 'superseded' (neutral), never a failure that blames the packet.
test('t/2045: no account at all + a PR head now read and different = SUPERSEDED (neutral), naming both heads; it is never a success', () => {
  const v = decideVerdict(good({ noAccount: true, packetFound: false, baselinePassed: false, timedOut: true, exitCode: undefined, headAtEnd: H2 }));
  assert.equal(v.conclusion, 'neutral'); assert.match(v.title, /SUPERSEDED/);
  assert.match(v.summary, new RegExp(H1)); assert.match(v.summary, new RegExp(H2)); assert.match(v.summary, /nothing was proven/);
});

test('t/2045: the same absence stays a FAILURE where superseded cannot be said: head unmoved, head unreadable, tooling changed or unknown, or a PARTIAL account', () => {
  const none = { noAccount: true, packetFound: false, baselinePassed: false, timedOut: true, exitCode: undefined };
  for (const [name, over, re] of [
    ['head unmoved', { headAtEnd: H1 }, /packet was not found/],
    ['head not read (null)', { headAtEnd: null }, /packet was not found/],
    ['head not read (short sha)', { headAtEnd: 'abc1234' }, /packet was not found/],
    ['tooling changed', { headAtEnd: H2, toolingChanged: true }, /changes the gate tooling/],
    ['tooling unknown', { headAtEnd: H2, toolingChanged: undefined }, /could not tell whether/],
    ['a partial account (noAccount false) and a moved head', { noAccount: false, headAtEnd: H2 }, /packet was not found/],
    ['noAccount is not the boolean true', { noAccount: 'true', headAtEnd: H2 }, /packet was not found/],
  ]) {
    const v = decideVerdict(good({ ...none, ...over }));
    assert.equal(v.conclusion, 'failure', name); assert.match(v.title, re, name);
  }
});
