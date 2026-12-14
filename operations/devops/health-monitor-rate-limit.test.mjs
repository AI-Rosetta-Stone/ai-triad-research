// t/1981: the GitHub rate-limit check moved from its own */15 workflow (which woke the scaled-to-zero app 96 times a day)
// onto health-monitor.yml's WARM path. These tests pin: the crons, the step conditions (a tiny `&&` / `==` evaluator over
// step outputs), that the cold path makes NO request, that the warm path makes exactly ONE extra GET /health after the probe,
// and the script's file mode (no request of its own, fail-closed). The workflow steps' bash bodies are run for real with a
// stub `curl` that counts requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const rd = (...p) => fs.readFileSync(path.join(repo, ...p), 'utf8').replace(/\r\n/g, '\n');
const MONITOR = rd('.github', 'workflows', 'health-monitor.yml');
const ALERT = rd('.github', 'workflows', 'github-rate-limit-alert.yml');
const SCRIPT = path.join(here, 'check-github-rate-limit.sh');

// ---- a small reader for the health-check job: its steps as {name,id,if,run} ----
export function jobText(text, job, next) {
  const a = text.indexOf(`\n  ${job}:\n`);
  assert.ok(a >= 0, `job ${job} not found`);
  const b = next ? text.indexOf(`\n  ${next}:\n`, a + 1) : text.length;
  assert.ok(b > a, `job ${next} not found after ${job}`);
  return text.slice(a, b);
}
export function stepsOf(job) {
  const parts = job.split(/\n      - /).slice(1);
  return parts.map((raw) => {
    const lines = ('- ' + raw).split('\n');
    const get = (k) => { const l = lines.find((x) => new RegExp(`^(?:- |  )\\s*${k}: `).test(x)); return l ? l.replace(new RegExp(`^.*?\\b${k}: `), '').replace(/\s+#.*$/, '').trim() : undefined; };
    const i = lines.findIndex((x) => /^ {8}run: \|/.test(x));
    let run;
    if (i >= 0) { const out = []; for (let k = i + 1; k < lines.length && (/^ {10}/.test(lines[k]) || lines[k] === ''); k++) out.push(lines[k].slice(10)); run = out.join('\n').replace(/\s+$/, '') + '\n'; }
    return { name: get('name'), id: get('id'), if: get('if'), run, shell: get('shell'), raw: lines.join('\n') };
  });
}
const HEALTH_JOB = stepsOf(jobText(MONITOR, 'health-check', 'schedule-staleness'));
const stepNamed = (re) => { const s = HEALTH_JOB.find((x) => re.test(x.name ?? '')); assert.ok(s, `no step matching ${re}`); return s; };

// ---- the evaluator: `a == 'x' && b == 'y' && fromJson(ref).field` over a map of outputs ----
export function evalIf(expr, ctx) {
  if (expr === undefined) return true; // no `if:` = success(): runs
  expr = expr.replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '');
  const val = (ref) => ctx[ref] ?? '';
  return expr.split(' && ').every((term) => {
    if (term.trim() === '!cancelled()') return true;
    let m = /^([\w.]+) == '([^']*)'$/.exec(term.trim());
    if (m) return val(m[1]) === m[2];
    m = /^fromJson\(([\w.]+)\)\.(\w+)$/.exec(term.trim());
    if (m) { const raw = val(m[1]); if (raw === '') throw new Error('fromJson of an empty string'); return Boolean(JSON.parse(raw)[m[2]]); }
    throw new Error('unsupported term: ' + term);
  });
}

// ---- bash + jq + a stub curl that counts requests ----
const bashOk = spawnSync('bash', ['-c', 'command -v jq >/dev/null && command -v curl >/dev/null'], { encoding: 'utf8' }).status === 0;
const skip = bashOk ? false : 'bash with jq and curl is not available here (the POSIX tests run on Linux/WSL)';
const toBashPath = (p) => (process.platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`) : p);
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1981-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const log = path.join(dir, 'curl.log');
  fs.writeFileSync(path.join(bin, 'curl'), [
    '#!/usr/bin/env bash',
    'out=""; url=""',
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; --max-time) shift 2;; -*) shift;; *) url="$1"; shift;; esac; done',
    'echo "GET $url" >> "$STUB_LOG"',
    'if [ "${STUB_FAIL:-}" = "1" ]; then echo "curl: (28) timed out" >&2; exit 28; fi',
    'if [ -n "$out" ]; then cat "$STUB_BODY" > "$out"; else cat "$STUB_BODY"; fi',
  ].join('\n') + '\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const body = path.join(dir, 'body.json');
  const requests = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  return { dir, bin, log, body, requests, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const BODY = (remaining) => JSON.stringify({ status: 'ok', ...(remaining === undefined ? {} : { githubRateLimitRemaining: remaining, githubRateLimitResetsAt: '2026-12-14T20:00:00.000Z' }) });
function runBash(sb, script, env = {}, args = [], input) {
  const r = spawnSync('bash', ['-c', script, 'x', ...args], {
    encoding: 'utf8', input,
    env: { ...process.env, PATH: `${toBashPath(sb.bin)}:${process.env.PATH}`, STUB_LOG: toBashPath(sb.log), STUB_BODY: toBashPath(sb.body), ...env },
  });
  return r;
}
const runScript = (sb, args, env, input) => runBash(sb, `"${toBashPath(SCRIPT)}" "$@"`, env, args, input);
const parse = (r) => JSON.parse(r.stdout.trim());

// =============== crons and workflow shape ===============
test('t/1981: health-monitor requests every 30 minutes (7,37) and still has the daily 05:43 cron; the old 15-minute list is gone', () => {
  const crons = [...MONITOR.matchAll(/^\s+- cron: '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(crons, ['7,37 * * * *', '43 5 * * *']);
});

test('t/1981: staging-role-drift still keys on the daily cron string, never on the 30-minute tick', () => {
  const job = jobText(MONITOR, 'staging-role-drift', null);
  assert.match(job, /if: github\.event_name == 'workflow_dispatch' \|\| github\.event\.schedule == '43 5 \* \* \*'/);
  assert.ok(!/7,37/.test(job));
  const sched = MONITOR.match(/- cron: '43 5 \* \* \*'/g);
  assert.equal(sched.length, 1);
});

test('t/1981: github-rate-limit-alert.yml has no schedule, keeps workflow_dispatch with limit_ceiling; scheduled-workflows.json no longer lists it and keeps health-monitor at 10h', () => {
  assert.ok(!/^\s*schedule:/m.test(ALERT), 'no schedule trigger');
  assert.match(ALERT, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}limit_ceiling:/m);
  const cfg = JSON.parse(rd('operations', 'devops', 'scheduled-workflows.json'));
  assert.ok(!cfg.workflows.some((w) => w.file === 'github-rate-limit-alert.yml'));
  assert.equal(cfg.workflows.find((w) => w.file === 'health-monitor.yml').maxSilentHours, 10);
});

test('t/1981: both workflows file the SAME alert issues: the three titles and the alert-escalated label', () => {
  const grab = (t) => ({
    titles: [...t.matchAll(/'(GitHub rate-limit[^']*)'/g)].map((m) => m[1]).sort(),
    label: /labels: \['alert-escalated'\]/.test(t),
  });
  const a = grab(ALERT); const m = grab(jobText(MONITOR, 'health-check', 'schedule-staleness'));
  assert.deepEqual(m.titles, ['GitHub rate-limit alert: /health unreachable', 'GitHub rate-limit alert: githubRateLimitRemaining invalid in /health', 'GitHub rate-limit alert: githubRateLimitRemaining missing from /health', 'GitHub rate-limit quota low on prod']);
  assert.deepEqual(m, a);
  assert.ok(m.label);
});

test('t/1981: health-monitor declares no limit_ceiling input, so its steps pass none and interpolate no ${{ }} expression into a shell string', () => {
  assert.ok(!/limit_ceiling/.test(MONITOR), 'no limit_ceiling anywhere in health-monitor.yml');
  for (const id of ['ratebody', 'ratelimit']) assert.ok(!/\$\{\{/.test(HEALTH_JOB.find((s) => s.id === id).run), id);
});

test('t/1981: permissions: the workflow already grants issues: write, and the rate-limit steps need nothing more', () => {
  assert.match(MONITOR, /^permissions:\n(?:.*\n)*? {2}issues: write/m);
  const steps = ['ratebody', 'ratelimit'].map((id) => HEALTH_JOB.find((s) => s.id === id));
  for (const s of steps) assert.ok(s && s.run && !/gh |GITHUB_TOKEN/.test(s.run));
});

// =============== step conditions: cold vs warm ===============
const steps = () => ({ body: stepNamed(/Fetch \/health once/), check: stepNamed(/Check GitHub rate-limit quota/), alert: stepNamed(/File or update rate-limit alert/) });
const ctxFor = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`steps.health.outputs.${k}`, v]));

test('t/1981: the extra request and the evaluation run ONLY when healthy=true AND warm=true; cold, unhealthy and unproven-replica runs skip both', () => {
  const { body, check } = steps();
  for (const s of [body, check]) {
    assert.equal(evalIf(s.if, ctxFor({ healthy: 'true', warm: 'true' })), true, 'warm + passed: runs');
    assert.equal(evalIf(s.if, ctxFor({ healthy: 'true', cold: 'true', failures: '0' })), false, 'cold: skipped');
    assert.equal(evalIf(s.if, ctxFor({ healthy: 'true', failures: '1' })), false, 'passed but replica not proven > 0 (no warm output): skipped');
    assert.equal(evalIf(s.if, ctxFor({ healthy: 'false', warm: 'true' })), false, 'probe failed: skipped');
    assert.equal(evalIf(s.if, ctxFor({})), false, 'no outputs at all: skipped');
  }
});

test('t/1981: the alert step runs only when the check succeeded AND says shouldAlert; a skipped check never reads as an alert', () => {
  const { alert } = steps();
  const c = (outcome, result) => ({ 'steps.ratelimit.outcome': outcome, 'steps.ratelimit.outputs.result': result });
  assert.equal(evalIf(alert.if, c('success', '{"shouldAlert":true,"kind":"quota-low"}')), true);
  assert.equal(evalIf(alert.if, c('success', '{"shouldAlert":false,"kind":"healthy"}')), false);
  assert.equal(evalIf(alert.if, c('skipped', '')), false, 'cold path: the check was skipped, nothing evaluated');
  assert.equal(evalIf(alert.if, c('failure', '')), false);
});

test('t/1981: the probe step: warm=true is written only on the passing branch with QueryOk and ReplicaCount > 0; the cold branch logs one skip line and writes no warm', () => {
  const probe = stepNamed(/Check health and data endpoints/);
  const run = probe.run;
  const cold = run.slice(run.indexOf('if ($ReplicaCount -eq 0) {'), run.indexOf('exit 0', run.indexOf('if ($ReplicaCount -eq 0) {')));
  assert.match(cold, /rate-limit evaluation skipped: app is cold \(no request made\)/);
  assert.ok(!/warm/.test(cold.replace(/rate-limit evaluation skipped[^\n]*/, '')), 'the cold branch writes no warm output');
  assert.equal((run.match(/warm=true/g) ?? []).length, 1);
  const w = run.slice(run.indexOf('warm=true') - 200, run.indexOf('warm=true'));
  assert.match(w, /if \(\$QueryOk -and \$ReplicaCount -gt 0\) \{/);
  assert.ok(run.indexOf('warm=true') > run.indexOf('"healthy=true"', run.indexOf('if ($Failures -eq 3)')), 'after the probe verdict');
  assert.match(run, /rate-limit evaluation skipped: replica count not proven > 0 \(no request made\)/);
});

test('t/1981: no step of the job other than the probe loop and the one warm step requests the app, and the one extra request is a single GET of /health', () => {
  const withCurl = HEALTH_JOB.filter((s) => s.run && s.shell !== 'pwsh' && /curl/.test(s.run));
  assert.deepEqual(withCurl.map((s) => s.id), ['ratebody']);
  assert.equal((steps().body.run.match(/curl /g) ?? []).length, 1);
  assert.match(steps().body.run, /"\$\{APP_URL\}\/health"/);
  assert.ok(!/curl|--file|health_url/i.test(steps().check.run.replace(/--file/, '')), 'the evaluator step makes no request of its own');
});

// =============== request counting: run the real step bodies with a stub curl ===============
function runWarmPath(sb, { fail = false, bodyText } = {}) {
  const { body, check } = steps();
  fs.writeFileSync(sb.body, bodyText ?? BODY(3000));
  const env = { APP_URL: 'https://app.example', RUNNER_TEMP: toBashPath(sb.dir), GITHUB_OUTPUT: toBashPath(path.join(sb.dir, 'out.txt')), STUB_FAIL: fail ? '1' : '0' };
  fs.writeFileSync(path.join(sb.dir, 'out.txt'), '');
  const r1 = runBash(sb, body.run, env);
  const checkRun = check.run;
  const r2 = runBash(sb, checkRun, env);
  const out = Object.fromEntries(fs.readFileSync(path.join(sb.dir, 'out.txt'), 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  return { r1, r2, out };
}

test('t/1981: WARM: exactly ONE extra GET, of /health; the evaluation reads that body and says healthy', { skip }, () => {
  const sb = sandbox();
  try {
    const { r1, r2, out } = runWarmPath(sb);
    assert.equal(r1.status, 0, r1.stderr); assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(sb.requests(), ['GET https://app.example/health']);
    assert.equal(out.fetched, 'true');
    assert.deepEqual({ ...JSON.parse(out.result), resetsAt: undefined }, { shouldAlert: false, kind: 'healthy', remaining: 3000, resetsAt: undefined, percent: 60 });
  } finally { sb.done(); }
});

test('t/1981: WARM, low quota: alert kind quota-low; the extra request is still exactly one', { skip }, () => {
  const sb = sandbox();
  try {
    const { out } = runWarmPath(sb, { bodyText: BODY(412) });
    assert.equal(sb.requests().length, 1);
    assert.equal(JSON.parse(out.result).kind, 'quota-low'); assert.equal(JSON.parse(out.result).shouldAlert, true);
  } finally { sb.done(); }
});

test('t/1981: WARM, the extra GET fails: its own health-check-failed alert, never "healthy"; one attempt only (no retry loop, no second request)', { skip }, () => {
  const sb = sandbox();
  try {
    const { out } = runWarmPath(sb, { fail: true });
    assert.equal(out.fetched, 'false');
    assert.equal(sb.requests().length, 1);
    assert.deepEqual({ a: JSON.parse(out.result).shouldAlert, k: JSON.parse(out.result).kind }, { a: true, k: 'health-check-failed' });
  } finally { sb.done(); }
});

test('t/1981: WARM, /health answers without the field: field-missing is its own alert', { skip }, () => {
  const sb = sandbox();
  try {
    const { out } = runWarmPath(sb, { bodyText: BODY(undefined) });
    assert.deepEqual({ a: JSON.parse(out.result).shouldAlert, k: JSON.parse(out.result).kind }, { a: true, k: 'field-missing' });
  } finally { sb.done(); }
});

test('t/1981: COLD: simulate the whole job: every step whose condition is false is not run, so there are 0 GETs and no evaluation', { skip }, () => {
  const sb = sandbox();
  try {
    const ctx = ctxFor({ healthy: 'true', cold: 'true', failures: '0' });
    let ran = 0;
    for (const s of HEALTH_JOB.filter((x) => x.id === 'ratebody' || x.id === 'ratelimit')) {
      if (!evalIf(s.if, ctx)) continue;
      ran++; runBash(sb, s.run, { APP_URL: 'https://app.example', RUNNER_TEMP: toBashPath(sb.dir), GITHUB_OUTPUT: toBashPath(path.join(sb.dir, 'o')) });
    }
    assert.equal(ran, 0); assert.deepEqual(sb.requests(), []);
  } finally { sb.done(); }
});

// =============== the script: file mode ===============
const HEALTHY = BODY(4000); const LOW = BODY(100);
const kind = (r) => { const j = parse(r); return [j.kind, j.shouldAlert]; };

test('t/1981 script: --file evaluates a body already fetched and makes NO request (healthy, low, field-missing)', { skip }, () => {
  const sb = sandbox();
  try {
    for (const [text, want] of [[HEALTHY, ['healthy', false]], [LOW, ['quota-low', true]], [BODY(undefined), ['field-missing', true]], ['not json at all', ['field-missing', true]]]) {
      const f = path.join(sb.dir, 'in.json'); fs.writeFileSync(f, text);
      const r = runScript(sb, ['--file', toBashPath(f)]);
      assert.equal(r.status, 0, r.stderr); assert.deepEqual(kind(r), want, text);
    }
    assert.deepEqual(sb.requests(), [], 'file mode never calls curl');
  } finally { sb.done(); }
});

test('t/1981 script: --file with a missing, empty or unreadable-by-name input is health-check-failed (fail-closed), still no request', { skip }, () => {
  const sb = sandbox();
  try {
    assert.deepEqual(kind(runScript(sb, ['--file', toBashPath(path.join(sb.dir, 'absent.json'))])), ['health-check-failed', true]);
    const e = path.join(sb.dir, 'empty.json'); fs.writeFileSync(e, '');
    assert.deepEqual(kind(runScript(sb, ['--file', toBashPath(e)])), ['health-check-failed', true]);
    assert.deepEqual(kind(runScript(sb, ['--file'])), ['health-check-failed', true], '--file with no path at all');
    assert.deepEqual(sb.requests(), []);
  } finally { sb.done(); }
});

test('t/1981 script: --file - reads the body from stdin; the ceiling argument still applies (and an empty ceiling means 5000)', { skip }, () => {
  const sb = sandbox();
  try {
    assert.deepEqual(kind(runScript(sb, ['--file', '-'], {}, HEALTHY)), ['healthy', false]);
    assert.deepEqual(kind(runScript(sb, ['--file', '-'], {}, '')), ['health-check-failed', true]);
    const f = path.join(sb.dir, 'in.json'); fs.writeFileSync(f, BODY(4000));
    assert.deepEqual(kind(runScript(sb, ['--file', toBashPath(f), '100000'])), ['quota-low', true], '4000 of a 100000 ceiling is 4%');
    assert.deepEqual(kind(runScript(sb, ['--file', toBashPath(f), ''])), ['healthy', false], 'blank limit_ceiling input = 5000');
    assert.deepEqual(sb.requests(), []);
  } finally { sb.done(); }
});

test('t/1981 script: URL mode (the workflow_dispatch live-fire) is unchanged: one GET when it answers, three attempts then health-check-failed when it never does', { skip }, () => {
  const sb = sandbox();
  try {
    fs.writeFileSync(sb.body, HEALTHY);
    const ok = runScript(sb, ['https://app.example/health', '5000']);
    assert.deepEqual(kind(ok), ['healthy', false]); assert.deepEqual(sb.requests(), ['GET https://app.example/health']);
    fs.rmSync(sb.log);
    const bad = runScript(sb, ['https://app.example/health'], { STUB_FAIL: '1' });
    assert.deepEqual(kind(bad), ['health-check-failed', true]);
    assert.equal(sb.requests().length, 3);
  } finally { sb.done(); }
});

// =============== Security p/131#427: nothing from /health or the arguments reaches bash arithmetic or the alert text unchecked ===============
const BT = String.fromCharCode(96);
const DL = '$' + '{{';
const bodyWith = (remaining, resetsAt = '2026-12-14T20:00:00.000Z') => JSON.stringify({ githubRateLimitRemaining: remaining, githubRateLimitResetsAt: resetsAt });
function evalBody(sb, text, args = []) {
  const f = path.join(sb.dir, 'b-' + Math.random().toString(36).slice(2) + '.json'); fs.writeFileSync(f, text);
  return runScript(sb, ['--file', toBashPath(f), ...args]);
}

test('Security p/131#427 (1): a githubRateLimitRemaining that is an EXPRESSION never runs: a[$(touch X)] makes no file X and alerts as field-invalid', { skip }, () => {
  const sb = sandbox();
  try {
    const XB = toBashPath(path.join(sb.dir, 'pwned-X'));
    const cases = ['a[$(touch ' + XB + ')]', '$(touch ' + XB + ')', BT + 'touch ' + XB + BT, '1+$(touch ' + XB + ')', 'x[' + BT + 'touch ' + XB + BT + ']'];
    for (const c of cases) {
      const r = evalBody(sb, bodyWith(c));
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(kind(r), ['field-invalid', true], c);
      assert.ok(!r.stdout.includes('touch'), 'the value is not echoed: ' + r.stdout);
      assert.equal(fs.readdirSync(sb.dir).includes('pwned-X'), false, 'no command ran for ' + c);
    }
  } finally { sb.done(); }
});

test('Security p/131#427 (1): anything that is not a plain whole count is field-invalid (expression, float, negative, leading zero, 16+ digits, object, array, bool); a real count still evaluates; missing is still field-missing', { skip }, () => {
  const sb = sandbox();
  try {
    for (const v of ['1+1', '-5', '3000.5', '010', '08', ' 5', '5 ', '1e3', '0x10', '1234567890123456', 'NaN']) {
      assert.deepEqual(kind(evalBody(sb, bodyWith(v))), ['field-invalid', true], JSON.stringify(v));
    }
    for (const v of [{ a: 1 }, [1], true, 3000.5, -5]) assert.deepEqual(kind(evalBody(sb, JSON.stringify({ githubRateLimitRemaining: v }))), ['field-invalid', true], JSON.stringify(v));
    assert.deepEqual(kind(evalBody(sb, bodyWith(0))), ['quota-low', true], '0 remaining is a real count');
    assert.deepEqual(kind(evalBody(sb, bodyWith('3000'))), ['healthy', false], 'a numeric STRING of digits is a count');
    assert.deepEqual(kind(evalBody(sb, bodyWith(999999999999999))), ['healthy', false], '15 digits');
    assert.deepEqual(kind(evalBody(sb, JSON.stringify({ status: 'ok' }))), ['field-missing', true]);
    assert.deepEqual(kind(evalBody(sb, JSON.stringify({ githubRateLimitRemaining: null }))), ['field-missing', true]);
  } finally { sb.done(); }
});

test('Security p/131#427 (1): a limit_ceiling that is not a whole number >= 1 is REFUSED (exit 2, nothing on stdout, nothing run); a valid one works', { skip }, () => {
  const sb = sandbox();
  try {
    const XB = toBashPath(path.join(sb.dir, 'pwned-C'));
    for (const c of ['abc', '0', '00', '-5', '1e3', '1.5', '0100', ' 5', '5000 ', '$(touch ' + XB + ')', 'a[$(touch ' + XB + ')]', '1234567890123456']) {
      const r = evalBody(sb, bodyWith(3000), [c]);
      assert.equal(r.status, 2, JSON.stringify(c) + ' ' + r.stdout);
      assert.equal(r.stdout, '', 'nothing on stdout');
      assert.match(r.stderr, /limit_ceiling must be a whole number of at least 1/);
    }
    assert.equal(fs.readdirSync(sb.dir).includes('pwned-C'), false, 'no command ran');
    assert.equal(kind(evalBody(sb, bodyWith(3000), ['1']))[0], 'healthy', 'a ceiling of 1');
    const u = runScript(sb, ['https://app.example/health', '0']);   // URL mode validates the ceiling too, before any request
    assert.equal(u.status, 2); assert.deepEqual(sb.requests(), []);
  } finally { sb.done(); }
});

test('Security p/131#427 (1): githubRateLimitResetsAt reaches the alert text only as an ISO-8601 timestamp; anything else is dropped with a WARN and the verdict stands', { skip }, () => {
  const sb = sandbox();
  try {
    const XB = toBashPath(path.join(sb.dir, 'pwned-R'));
    for (const v of ['$(touch ' + XB + ')', '"; touch x #', 'tomorrow', '2026-12-14 20:00:00', '2026-12-14T20:00:00Z; id']) {
      const r = evalBody(sb, bodyWith(100, v));
      assert.deepEqual(kind(r), ['quota-low', true], v);
      assert.equal(parse(r).resetsAt, '', v); assert.ok(!r.stdout.includes('touch'));
      assert.match(r.stderr, /not an ISO-8601 timestamp/);
    }
    for (const v of ['2026-12-14T20:00:00.000Z', '2026-12-14T20:00:00Z', '2026-12-14T20:00:00+05:30']) assert.equal(parse(evalBody(sb, bodyWith(100, v))).resetsAt, v);
    assert.equal(fs.readdirSync(sb.dir).includes('pwned-R'), false);
  } finally { sb.done(); }
});

test('Security p/131#427 (2): the github-script steps read the result from env (RESULT + JSON.parse(process.env.RESULT)); their script text holds no expression interpolation', () => {
  const monitor = stepsOf(jobText(MONITOR, 'health-check', 'schedule-staleness')).find((s) => /File or update rate-limit alert/.test(s.name));
  const alertWf = stepsOf(jobText(ALERT, 'check-rate-limit', null)).find((s) => /File or update alert issue/.test(s.name));
  for (const [label, s, id] of [['health-monitor', monitor, 'ratelimit'], ['github-rate-limit-alert', alertWf, 'check']]) {
    assert.ok(s, label);
    const script = s.raw.slice(s.raw.indexOf('script: |'));
    assert.ok(!script.includes(DL), label + ': no expression inside the script text');
    assert.match(script, /JSON\.parse\(process\.env\.RESULT\)/);
    assert.ok(s.raw.includes('env:\n          RESULT: ' + DL + ' steps.' + id + '.outputs.result }}'), label + ': the value arrives through env');
  }
});

test('t/1981: the alert issue titles and bodies cover field-invalid in BOTH workflows; the recovery step still runs when an earlier rate-limit step failed', () => {
  for (const text of [MONITOR, ALERT]) {
    assert.match(text, /'field-invalid': 'GitHub rate-limit alert: githubRateLimitRemaining invalid in \/health'/);
    assert.match(text, /kind === 'field-invalid'/);
  }
  const close = HEALTH_JOB.find((s) => /Auto-close resolved issues/.test(s.name));
  assert.equal(evalIf(close.if, { 'steps.health.outputs.healthy': 'true' }), true);
  assert.match(close.if, /!cancelled\(\)/, 'a failed rate-limit step does not skip the auto-close of a recovered health alert');
});

// =============== Quality p/119#405 ===============
test('Quality p/119#405 (extra-get-retries): the ratebody curl makes ONE attempt: no --retry, no --retry-all-errors, and a single curl line (curl\'s own retries are invisible to a call-counting stub)', () => {
  const run = HEALTH_JOB.find((s) => s.id === 'ratebody').run;
  const curlLines = run.split('\n').filter((l) => /\bcurl\b/.test(l) && !/^\s*#/.test(l));
  assert.equal(curlLines.length, 1, curlLines.join('\n'));
  assert.ok(!/--retry/.test(run), 'no --retry / --retry-all-errors / --retry-delay anywhere in the step');
  assert.match(curlLines[0], /--max-time 30 /);
});

test('Quality p/119#405: the alert steps look the open issue up by the alert-escalated label (a changed label would file a duplicate issue per run)', () => {
  const monitor = HEALTH_JOB.find((s) => /File or update rate-limit alert/.test(s.name));
  const alertWf = stepsOf(jobText(ALERT, 'check-rate-limit', null)).find((s) => /File or update alert issue/.test(s.name));
  for (const s of [monitor, alertWf]) {
    const lookup = s.raw.slice(s.raw.indexOf('listForRepo'), s.raw.indexOf('const already'));
    assert.match(lookup, /state: 'open'/); assert.match(lookup, /labels: 'alert-escalated',/);
  }
});
