// t/941 (t/891 follow-up; replaces t/937's rerun-gate-script.test.mjs): the rerun job's BUCKET GATE. t/891's cache marker never held,
// because the runner gives a workflow_run job a read-only cache unless the originating event was a push to main, so most triggers swept.
// The gate now decides from ONE read of this workflow's own runs: at most one sweep per 10-minute CLOCK bucket (6 an hour) among
// workflow_run triggers. These tests run the REAL `run:` block of the 'Bucket gate (t/941)' step under `bash -e`, as the runner does,
// with a stub `gh` that applies the step's real --jq expression (so the expression is under test too) to a canned runs list, and assert
// the exit status and `due=` every time (t/937's lesson: a gate that exits 1 when it says "due" is a broken gate).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const yml = readFileSync(path.join(root, '.github', 'workflows', 'enqueue-sweep.yml'), 'utf8').replace(/\r\n/g, '\n');

function bashPath() {
  for (const p of ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) if (existsSync(p)) return p;
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['bash'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; }
}
const BASH = bashPath();
function haveJq() { try { execFileSync('jq', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } }
const HAVE_JQ = haveJq();
const SKIP = (!BASH && 'no bash') || (!HAVE_JQ && 'no jq (the gh stub applies the real --jq expression with it)') || false;
// Git Bash on Windows: a `C:/...` PATH entry would split at the drive colon, so use the MSYS form `/c/...`. Linux paths are unchanged.
const fwd = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):\//, (_, d) => `/${d.toLowerCase()}/`);

/** PURE. The `run:` script of the step named `stepName` in a workflow's text (de-indented), or null. */
export function stepScript(text, stepName) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((l) => l.includes(`- name: ${stepName}`));
  if (at < 0) return null;
  const nameIndent = /^\s*/.exec(lines[at])[0].length;
  let run = -1;
  for (let i = at + 1; i < lines.length; i++) {
    if (lines[i].trim() !== '' && /^\s*/.exec(lines[i])[0].length <= nameIndent) break;
    if (/^\s*run: \|\s*$/.test(lines[i])) { run = i; break; }
  }
  if (run < 0) return null;
  const runIndent = /^\s*/.exec(lines[run])[0].length;
  const body = [];
  for (let i = run + 1; i < lines.length; i++) {
    if (lines[i].trim() !== '' && /^\s*/.exec(lines[i])[0].length <= runIndent) break;
    body.push(lines[i]);
  }
  const bodyIndent = Math.min(...body.filter((l) => l.trim() !== '').map((l) => /^\s*/.exec(l)[0].length));
  return body.map((l) => l.slice(bodyIndent)).join('\n');
}

const GATE = 'Bucket gate (t/941)';
const script = stepScript(yml, GATE);
const DAY = '2026-12-01';
const iso = (hms) => `${DAY}T${hms}Z`;
const epoch = (hms) => Date.parse(iso(hms)) / 1000;

// A `gh` that logs its arguments and, like the real one, applies the --jq expression it is given. The list is filtered by the
// created>= parameter in the URL, so a wrong `since` shows up as missing runs.
const GH_STUB = [
  '#!/usr/bin/env bash',
  'echo "$*" >> "$STUB_LOG"',
  'if [ "$STUB_MODE" = fail ]; then echo "gh: HTTP 502 Bad Gateway" >&2; exit 1; fi',
  'if [ "$STUB_MODE" = garbage ]; then echo "<html>not a runs list</html>"; exit 0; fi',
  'url="$2"; expr=""',
  'shift 2',
  'while [ $# -gt 0 ]; do if [ "$1" = "--jq" ]; then expr="$2"; shift; fi; shift; done',
  'since=$(printf "%s" "$url" | sed -n "s/.*created=>=\\([^&]*\\).*/\\1/p")',
  // `tr -d '\r'`: the Windows jq used on a developer machine ends lines with CRLF; gh --jq on the Linux runner ends them with LF.
  'jq --arg since "$since" \'{workflow_runs: [.workflow_runs[] | select(.created_at >= $since)]}\' "$STUB_FIXTURE" | jq -r "$expr" | tr -d "\\r"',
].join('\n');

/**
 * Runs `scr` under `bash -e`. `runs`: [{ id, at: 'HH:MM:SS', status, conclusion }] (any order; listed newest first like the API).
 * `own`: this run's { id, at }. `now` (default own.at + 3 s) pins `date +%s`.
 */
function runGate(scr, { event = 'workflow_run', own = { id: 1000, at: '10:05:00' }, runs = [], now, mode = 'ok', includeOwn = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 't941-'));
  try {
    const all = [...runs, ...(includeOwn ? [{ id: own.id, at: own.at, status: 'in_progress', conclusion: null }] : [])];
    const list = all.sort((a, b) => b.id - a.id).map((r) => ({ id: r.id, created_at: typeof r.at === 'string' && r.at.length === 8 ? iso(r.at) : r.at, status: r.status ?? 'completed', conclusion: r.conclusion ?? null }));
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify({ workflow_runs: list }));
    writeFileSync(path.join(dir, 'gh'), GH_STUB);
    chmodSync(path.join(dir, 'gh'), 0o755);
    const nowEpoch = now ?? epoch(own.at) + 3;
    writeFileSync(path.join(dir, 'gate.sh'), `date() { if [ "$1" = "+%s" ]; then echo ${nowEpoch}; else command date "$@"; fi; }\n${scr}\n`);
    const out = path.join(dir, 'github_output');
    const log = path.join(dir, 'gh.log');
    writeFileSync(log, '');
    const r = spawnSync(BASH, ['-c', `export PATH="${fwd(dir)}:$PATH"; bash -e "${fwd(path.join(dir, 'gate.sh'))}"`], {
      encoding: 'utf8',
      env: { ...process.env, EVENT: event, REPO: 'AI-Rosetta-Stone/ai-triad-research', RUN_ID: String(own.id), BUCKET_SECONDS: '600', GH_TOKEN: 'x', GITHUB_OUTPUT: fwd(out), STUB_MODE: mode, STUB_FIXTURE: fwd(path.join(dir, 'fixture.json')), STUB_LOG: fwd(log) },
    });
    const text = existsSync(out) ? readFileSync(out, 'utf8') : '';
    const kv = Object.fromEntries(text.split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    const ghCalls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    return { status: r.status, due: kv.due ?? null, calls: kv.calls ?? null, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, ghCalls };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const done = (id, at, conclusion = 'success') => ({ id, at, status: 'completed', conclusion });
const GATE_TEST = { skip: SKIP };

test('t/941: the real gate script is found', () => {
  assert.ok(script && script.includes('BUCKET_SECONDS'), "the 'Bucket gate (t/941)' run: block was extracted from enqueue-sweep.yml");
});

test('t/941 gate: no other run in this bucket -> due=true, exit 0, ONE gh call with per_page=100 and created>= two buckets back', GATE_TEST, () => {
  const r = runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [] });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.due, 'true');
  assert.equal(r.calls, '1');
  assert.equal(r.ghCalls.length, 1);
  assert.match(r.ghCalls[0], /^api repos\/AI-Rosetta-Stone\/ai-triad-research\/actions\/workflows\/enqueue-sweep\.yml\/runs\?created=>=2026-12-01T09:45:03Z&per_page=100 --jq /);
  assert.match(r.out, /::notice::t\/941: first run of the 10:00Z bucket; sweeping\. Gate cost: 1 REST call\./);
});

test('t/941 gate: an earlier non-cancelled run in the same bucket -> due=false, exit 0, the notice names it', GATE_TEST, () => {
  const r = runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:02:00')] });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.due, 'false');
  assert.match(r.out, /::notice::t\/941: run 990 \(completed\/success\) already holds the 10:00Z bucket/);
  // a failed earlier run counts too: it ran, and a second sweep this bucket is what the cap prevents
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:02:00', 'failure')] }).due, 'false');
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:02:00', 'skipped')] }).due, 'false');
});

test('t/941 gate: earlier runs in the bucket that were ALL cancelled -> due=true (a cancelled run swept nothing)', GATE_TEST, () => {
  const r = runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:02:00', 'cancelled'), done(995, '10:04:00', 'cancelled')] });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.due, 'true', r.out);
  // one cancelled and one that ran: the one that ran holds the bucket
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:02:00', 'cancelled'), done(995, '10:04:00')] }).due, 'false');
});

test('t/941 gate: an earlier run still in progress (or queued) in the bucket -> due=false: it is doing, or about to do, this bucket\'s sweep', GATE_TEST, () => {
  // Reasoning: the workflow-level concurrency group lets one run be active, so an in-progress or queued earlier run is the bucket's sweeper.
  // If it then fails or is cancelled the bucket goes without a sweep for at most 10 minutes (fails closed, bounded); counting it is what
  // stops two runs both sweeping when they overlap.
  for (const status of ['in_progress', 'queued', 'pending', 'waiting']) {
    const r = runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [{ id: 990, at: '10:02:00', status, conclusion: null }] });
    assert.equal(r.status, 0, `${status}: ${r.out}`);
    assert.equal(r.due, 'false', status);
  }
});

test('t/941 gate: a run in the PREVIOUS bucket, and a LATER run in this bucket, do not hold this bucket', GATE_TEST, () => {
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '09:58:00')] }).due, 'true', 'earlier bucket only');
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(1010, '10:06:00')] }).due, 'true', 'a later id is not an earlier sweeper');
  // the next bucket
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(1010, '10:12:00')] }).due, 'true');
});

test('t/941 gate: the exact bucket edge. 09:59:59 and 10:00:01 are DIFFERENT buckets; 10:00:01 and 10:09:59 are the SAME bucket', GATE_TEST, () => {
  // own run at 10:00:01, earlier run at 09:59:59: different buckets, so due
  const apart = runGate(script, { own: { id: 1000, at: '10:00:01' }, runs: [done(990, '09:59:59')] });
  assert.equal(apart.status, 0, apart.out);
  assert.equal(apart.due, 'true', 'two sweeps 2 seconds apart across a bucket edge are allowed: this is a bucket cap, not a minimum interval');
  // own run at 10:09:59, earlier run at 10:00:01: same bucket, so not due
  assert.equal(runGate(script, { own: { id: 1000, at: '10:09:59' }, runs: [done(990, '10:00:01')] }).due, 'false');
  // own run at 10:10:01, earlier at 10:09:59: different buckets
  assert.equal(runGate(script, { own: { id: 1000, at: '10:10:01' }, runs: [done(990, '10:09:59')] }).due, 'true');
  // exactly on the edge: 10:10:00 is the START of the next bucket
  assert.equal(runGate(script, { own: { id: 1000, at: '10:10:00' }, runs: [done(990, '10:09:59')] }).due, 'true');
  assert.equal(runGate(script, { own: { id: 1000, at: '10:10:05' }, runs: [done(990, '10:10:00')] }).due, 'false');
});

test('t/941 gate: the bucket is the one of THIS run\'s created_at, not of when the step started (a run that queued across an edge)', GATE_TEST, () => {
  // created 10:09:58, but the job only started at 10:10:03 (it waited behind another run). Its bucket is 10:00, so the 10:09:00 run holds it.
  const r = runGate(script, { own: { id: 1000, at: '10:09:58' }, now: epoch('10:10:03'), runs: [done(990, '10:09:00')] });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.due, 'false');
  // and with no one earlier it sweeps and says which bucket
  const first = runGate(script, { own: { id: 1000, at: '10:09:58' }, now: epoch('10:10:03'), runs: [] });
  assert.equal(first.due, 'true');
  assert.match(first.out, /first run of the 10:00Z bucket/);
});

test('t/941 gate: the list call fails, returns something that is not a runs list, omits this run, or has a malformed row -> due=true, exit 0, a WARN (fails OPEN)', GATE_TEST, () => {
  const fail = runGate(script, { mode: 'fail', runs: [done(990, '10:02:00')] });
  assert.equal(fail.status, 0, fail.out);
  assert.equal(fail.due, 'true');
  assert.match(fail.out, /::warning::t\/941: could not list this workflow's runs/);
  const garbage = runGate(script, { mode: 'garbage', runs: [done(990, '10:02:00')] });
  assert.equal(garbage.status, 0, garbage.out);
  assert.equal(garbage.due, 'true');
  assert.match(garbage.out, /::warning::t\/941: the runs list was unreadable or did not contain this run/);
  const missingOwn = runGate(script, { includeOwn: false, runs: [done(990, '10:02:00')] });
  assert.equal(missingOwn.status, 0, missingOwn.out);
  assert.equal(missingOwn.due, 'true');
  assert.match(missingOwn.out, /did not contain this run \(1000\)/);
  const empty = runGate(script, { includeOwn: false, runs: [] });
  assert.equal(empty.due, 'true');
  assert.equal(empty.status, 0);
  const malformed = runGate(script, { runs: [{ id: 'x1', at: '10:02:00', status: 'completed', conclusion: 'success' }] });
  assert.equal(malformed.status, 0, malformed.out);
  assert.equal(malformed.due, 'true');
  assert.match(malformed.out, /::warning::t\/941/);
  const badTime = runGate(script, { runs: [{ id: 990, at: 'yesterday', status: 'completed', conclusion: 'success' }] });
  assert.equal(badTime.due, 'true');
  assert.match(badTime.out, /::warning::t\/941/);
});

test('t/941 gate: a non-workflow_run event (schedule, workflow_dispatch) skips the gate: due=true, calls=0, NO gh call, exit 0', GATE_TEST, () => {
  for (const event of ['schedule', 'workflow_dispatch']) {
    const r = runGate(script, { event, runs: [done(990, '10:02:00')] });
    assert.equal(r.status, 0, `${event}: ${r.out}`);
    assert.equal(r.due, 'true', event);
    assert.equal(r.calls, '0', event);
    assert.deepEqual(r.ghCalls, [], `${event}: the gate made no API call`);
  }
});

test('t/941 gate: a schedule/dispatch run is NOT filtered out of the list: it holds the bucket for later workflow_run triggers (the expression has no event filter)', GATE_TEST, () => {
  assert.doesNotMatch(script, /\.event\b|event ==|select\(\.event/);
  // the stub list carries no event field at all, yet an earlier run holds the bucket: which event started it is not asked
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:01:00')] }).due, 'false');
});

test('t/941 gate: more than 30 runs in the window are all seen (per_page=100, one call)', GATE_TEST, () => {
  const many = Array.from({ length: 60 }, (_, i) => done(900 + i, `09:5${i % 10}:${String(10 + (i % 40)).padStart(2, '0')}`, 'cancelled'));
  const withHolder = [...many, done(970, '10:01:30')];
  const r = runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: withHolder });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.due, 'false');
  assert.equal(r.ghCalls.length, 1, 'still one call');
  assert.match(script, /per_page=100/);
});

// ── red arms: the tests above fail when the gate is wrong ──

test('t/941 red arm (mutants): dropping the cancelled filter, bucketing by now, dropping the id filter, or failing closed is each caught', GATE_TEST, () => {
  const mutate = (from, to) => { assert.ok(script.includes(from), `mutation anchor present: ${from}`); return script.replace(from, to); };
  // (a) cancelled runs hold the bucket
  const noCancelled = mutate('[ "$conclusion" != cancelled ] || continue', ':');
  assert.equal(runGate(noCancelled, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:02:00', 'cancelled')] }).due, 'false', 'mutant (a) is wrong where the real gate says due');
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [done(990, '10:02:00', 'cancelled')] }).due, 'true');
  // (b) bucket from the step's start time instead of the run's created_at
  const byNow = mutate('own_epoch=$(date -u -d "$own" +%s)', 'own_epoch=$now');
  const edge = { own: { id: 1000, at: '10:09:58' }, now: epoch('10:10:03'), runs: [done(990, '10:09:00')] };
  assert.equal(runGate(byNow, edge).due, 'true', 'mutant (b) lets a second sweep into the 10:00 bucket');
  assert.equal(runGate(script, edge).due, 'false');
  // (c) no "earlier id" filter: a later run (and the run itself) would hold the bucket
  const noIdFilter = mutate('[ "$id" -lt "$RUN_ID" ] || continue', ':');
  assert.equal(runGate(noIdFilter, { own: { id: 1000, at: '10:05:00' }, runs: [] }).due, 'false', 'mutant (c) makes the first run of a bucket skip itself');
  assert.equal(runGate(script, { own: { id: 1000, at: '10:05:00' }, runs: [] }).due, 'true');
  // (d) fail closed on an API error
  const closed = mutate('sweeping now (fails open)."\n  echo "due=true"', 'sweeping now (fails open)."\n  echo "due=false"');
  assert.equal(runGate(closed, { mode: 'fail', runs: [] }).due, 'false', 'mutant (d) skips when the list cannot be read');
  assert.equal(runGate(script, { mode: 'fail', runs: [] }).due, 'true');
});

test('t/941 red arm: origin/main\'s gate was a cache-marker gate; this test finds no bucket gate there, and the old gate exits 1 on an old marker (t/937)', () => {
  // The test file as a whole is red on a workflow without the 'Bucket gate (t/941)' step: stepScript() returns null and every gate test above fails.
  assert.equal(stepScript('jobs:\n  rerun:\n    steps:\n      - name: Minimum interval gate (t/891)\n        run: |\n          echo hi\n', GATE), null);
});

// ── structure and comments ──

test('t/941 structure: the cache steps and the marker are gone, the gate script is last-line clean, and the comments say "bucket" not "minimum interval"', () => {
  const rerun = yml.slice(yml.indexOf('\n  rerun:\n'));
  assert.doesNotMatch(rerun, /actions\/cache|rerun-marker|\.rerun-marker|MIN_INTERVAL_SECONDS|Save the marker|Write the marker|Look up the last sweep marker/);
  // every mention of a "minimum interval" in the rerun job or its header comment is a denial
  const head = yml.slice(yml.indexOf('# t/891: GitHub fires this cron'), yml.indexOf('\n  rerun:\n'));
  for (const text of [head, rerun]) for (const m of text.matchAll(/minimum interval/gi)) assert.match(text.slice(Math.max(0, m.index - 6), m.index), /NOT a $/, `'minimum interval' only as "NOT a minimum interval": ...${text.slice(Math.max(0, m.index - 40), m.index + 30)}...`);
  assert.match(head, /at most ONE sweep per 10-minute clock\s+# bucket \(6 an hour\)/);
  assert.match(script, /at most ONE sweep per 10-minute CLOCK bucket \(6 an hour\)/);
  assert.match(script, /This is NOT a minimum interval/);
  assert.match(script, /A schedule or workflow_dispatch run skips the gate and always sweeps; it also counts as its\s+# bucket's run for later workflow_run triggers/);
  // the gate step ends on an if/else, never on a `[ ... ] && cmd` (the t/891 defect; last-line-guard-scan.test.mjs also scans it)
  const last = script.trim().split('\n').filter((l) => !/^\s*#/.test(l)).at(-1).trim();
  assert.equal(last, 'fi');
});

// ── the replay over the 30 real sweeps (Lead t/941#5 condition 4) ──
// [id, created (UTC, 2026-12-01), conclusion, in the t/941#3 table of 30]; the 3 extra runs are neighbours in the same buckets and are
// context for the gate. Read from the Actions API 12-01 10:50Z. Every one is a workflow_run run (t1-approval-guard or CI trigger).
const REAL = [
  ['46604602165', '08:10:51', 'failure', false],
  ['46604614112', '08:10:56', 'cancelled', true],
  ['46604644182', '08:11:09', 'failure', true],
  ['46604763192', '08:11:58', 'failure', true],
  ['46604813890', '08:12:18', 'cancelled', true],
  ['46604827018', '08:12:24', 'failure', true],
  ['46605679491', '08:18:07', 'failure', true],
  ['46605753403', '08:18:37', 'failure', true],
  ['46605865501', '08:19:22', 'failure', true],
  ['46607580974', '08:30:34', 'success', true],
  ['46608696667', '08:37:49', 'success', true],
  ['46625123172', '10:17:45', 'success', true],
  ['46625258208', '10:18:33', 'success', true],
  ['46626405053', '10:25:23', 'success', true],
  ['46626464529', '10:25:44', 'success', true],
  ['46626928484', '10:28:31', 'success', true],
  ['46627010690', '10:29:01', 'success', true],
  ['46627583616', '10:32:22', 'success', true],
  ['46627594504', '10:32:26', 'success', true],
  ['46627776099', '10:33:31', 'success', true],
  ['46627820490', '10:33:47', 'success', true],
  ['46628115135', '10:35:33', 'success', true],
  ['46628373788', '10:37:06', 'success', true],
  ['46628538167', '10:38:05', 'success', true],
  ['46628618772', '10:38:34', 'cancelled', true],
  ['46628631772', '10:38:39', 'success', true],
  ['46628683683', '10:38:58', 'cancelled', true],
  ['46628712441', '10:39:09', 'cancelled', true],
  ['46628727686', '10:39:15', 'success', true],
  ['46629189555', '10:42:03', 'success', true],
  ['46629228167', '10:42:18', 'success', true],
  ['46629278946', '10:42:37', 'cancelled', false],
  ['46629335483', '10:42:58', 'success', false],
];

/** The gate's decision for each non-cancelled real run, as the real script would have made it at the time (only runs created by then exist). */
function replay() {
  const out = [];
  for (const [id, at, conclusion, inTable] of REAL) {
    if (conclusion === 'cancelled') { out.push({ id, at, conclusion, inTable, due: null }); continue; }
    const t = epoch(at) + 3;
    const existing = REAL.filter(([i, a]) => i !== id && epoch(a) <= t && BigInt(i) < BigInt(id)).map(([i, a, c]) => ({ id: Number(BigInt(i) % 1000000000n), at: a, status: 'completed', conclusion: c }));
    // ids are large; shift them into a safe integer range keeping their order (all share the same 46... prefix)
    const own = { id: Number(BigInt(id) % 1000000000n), at };
    const r = runGate(script, { own, runs: existing, now: t });
    assert.equal(r.status, 0, `${id}: ${r.out}`);
    out.push({ id, at, conclusion, inTable, due: r.due === 'true' });
  }
  return out;
}

test('t/941 replay: over the real runs, at most one sweep per bucket, and every bucket with a non-cancelled run has exactly one (the first)', GATE_TEST, () => {
  const rows = replay();
  const bucketOf = (at) => Math.floor(epoch(at) / 600);
  const byBucket = new Map();
  for (const r of rows) { const k = bucketOf(r.at); if (!byBucket.has(k)) byBucket.set(k, []); byBucket.get(k).push(r); }
  const lines = [];
  let sweeps = 0;
  let live = 0;
  for (const [k, rs] of [...byBucket].sort((a, b) => a[0] - b[0])) {
    const label = new Date(k * 600 * 1000).toISOString().slice(11, 16);
    const nonCancelled = rs.filter((r) => r.conclusion !== 'cancelled');
    const due = nonCancelled.filter((r) => r.due);
    live += nonCancelled.length;
    sweeps += due.length;
    if (nonCancelled.length === 0) { assert.equal(due.length, 0); lines.push(`${label}Z  ${rs.length} runs, all cancelled: no sweep, no live run left without one`); continue; }
    assert.equal(due.length, 1, `bucket ${label}Z: exactly one sweep among ${nonCancelled.length} live runs`);
    assert.equal(due[0].id, nonCancelled.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))[0].id, `bucket ${label}Z: the first live run is the one that sweeps`);
    lines.push(`${label}Z  ${rs.length} runs (${nonCancelled.length} live): sweeps ${due[0].id} at ${due[0].at}; skips ${nonCancelled.length - 1}`);
  }
  // never more than 6 sweeps in any clock hour
  const perHour = {};
  for (const r of rows) if (r.due) perHour[r.at.slice(0, 2)] = (perHour[r.at.slice(0, 2)] ?? 0) + 1;
  for (const [h, n] of Object.entries(perHour)) assert.ok(n <= 6, `hour ${h}: ${n} sweeps`);
  assert.ok(sweeps < live, 'the gate skips some triggers');
  if (process.env.T941_PRINT_REPLAY) {
    console.log('REPLAY | run | UTC | in the 30 | conclusion | gate');
    for (const r of rows) console.log(`REPLAY | ${r.id} | ${r.at} | ${r.inTable ? 'yes' : 'context'} | ${r.conclusion} | ${r.due === null ? 'cancelled, never reaches the gate' : r.due ? 'SWEEPS' : 'skips'}`);
    console.log(`REPLAY-BUCKETS\n${lines.join('\n')}`);
    console.log(`REPLAY-TOTAL live runs ${live}, sweeps ${sweeps}, buckets ${byBucket.size}, per hour ${JSON.stringify(perHour)}`);
  }
});
