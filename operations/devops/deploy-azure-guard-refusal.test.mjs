// t/960 (false Sev-1 #5552): a deploy refused BEFORE the Bicep apply must not run the rollback, the re-authenticate step,
// the restored-revision check or the Sev-1 step; a failure or cancellation of the apply, and any failure after it, must keep
// today's behaviour exactly.
//
// WHAT THIS TEST IS: deploy-azure.yml's step conditions are GitHub Actions expressions, and nothing in the repo evaluated them
// (the Pester files under tests/DeployAzure*.Tests.ps1 match text and say Pester cannot execute the wiring). This file parses the
// REAL workflow, evaluates every step's `if:` with a small evaluator and simulates the deploy job for a scenario.
//
// IT IS A MODEL, NOT GITHUB. It rests on these assumptions about GitHub's documented semantics, which this test does not re-verify:
//   1. a step that did not run has outcome 'skipped' and no outputs (an output reads as ''); an UNKNOWN step id reads null;
//   2. == and != compare strings case-insensitively, null counts as '';
//   3. an `if:` with no status function (always/success/failure/cancelled) is wrapped in `success() &&`; a step with no `if:` is `success()`;
//   4. after a failed step the job status is 'failure' (failure() true, success() false); after a CANCELLED step it is 'cancelled'
//      (cancelled() true, success() and failure() false) and steps with always() still run;
//   5. a step whose run script ends in an unconditional `exit 1` fails; continue-on-error steps never change the job status.
// Calibration: the same model replayed the real incident run 45704733353 (workflow at head d5fdb70e0, the real step conclusions)
// and matched all 53 steps (t/960#2); the INCIDENT REPLAY arm below keeps a fixture of that run's non-skipped step names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKFLOW = readFileSync(path.join(root, '.github', 'workflows', 'deploy-azure.yml'), 'utf8').replace(/\r\n/g, '\n');
const CLAUSE = "&& steps.deploy.outcome != 'skipped'";
const TAIL = "&& steps.current_revision.outputs.revision != ''";

// ── parser: the steps of one job ──
export function parseSteps(text, job = 'deploy') {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const steps = [];
  let cur = null;
  let inJob = false;
  for (let i = lines.findIndex((l) => /^jobs:/.test(l)) + 1; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if ((m = /^  ([a-z0-9-]+):\s*$/.exec(l))) { inJob = m[1] === job; cur = null; continue; }
    if (!inJob) continue;
    if (/^      - /.test(l)) { cur = { n: steps.length + 1, line: i + 1, name: '', uses: '', id: '', ifc: null, coe: false, body: [] }; steps.push(cur); }
    if (!cur) continue;
    cur.body.push(l);
    if ((m = /^(?:      - |        )name: (.*)$/.exec(l))) cur.name = m[1];
    if ((m = /^(?:      - |        )uses: (\S+)/.exec(l))) cur.uses = m[1];
    if ((m = /^(?:      - |        )id: (.*)$/.exec(l))) cur.id = m[1].trim();
    if (/^        continue-on-error: true/.test(l)) cur.coe = true;
    if ((m = /^        if: (.*)$/.exec(l))) {
      if (/^[>|]/.test(m[1])) { let t = ''; for (let j = i + 1; j < lines.length && /^          /.test(lines[j]); j++) t += `${lines[j].trim()} `; cur.ifc = t.trim(); } else cur.ifc = m[1].trim();
    }
  }
  for (const s of steps) if (!s.name && s.uses) s.name = `Run ${s.uses}`; // GitHub's display name for an unnamed `uses:` step
  return steps;
}

// ── evaluator: the expression subset the deploy job uses ──
function tokenize(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "'") {
      let j = i + 1; let v = '';
      while (j < s.length) { if (s[j] === "'" && s[j + 1] === "'") { v += "'"; j += 2; } else if (s[j] === "'") break; else v += s[j++]; }
      out.push({ t: 'str', v }); i = j + 1; continue;
    }
    const two = s.slice(i, i + 2);
    if (['&&', '||', '==', '!='].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('!()'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    const m = /^[A-Za-z_][A-Za-z0-9_.\-]*/.exec(s.slice(i));
    if (!m) throw new Error(`cannot tokenize at: ${s.slice(i, i + 30)}`);
    out.push({ t: 'id', v: m[0] }); i += m[0].length;
  }
  return out;
}
const truthy = (v) => !(v === null || v === undefined || v === '' || v === false || v === 0);
const lower = (v) => (v === null || v === undefined ? '' : String(v)).toLowerCase();

/** Evaluates a GitHub expression against ctx = { steps: { id: { outcome, outputs } }, jobStatus: 'success'|'failure'|'cancelled' }. */
export function evalExpr(expr, ctx) {
  const toks = tokenize(expr.replace(/^\$\{\{\s*|\s*\}\}$/g, '').trim());
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const lookup = (pathStr) => {
    const parts = pathStr.split('.');
    if (parts[0] !== 'steps') return null;
    const st = ctx.steps[parts[1]];
    if (!st) return null; // unknown step id
    if (parts[2] === 'outcome' || parts[2] === 'conclusion') return st.outcome;
    if (parts[2] === 'outputs') return st.outputs?.[parts[3]] ?? '';
    return null;
  };
  const primary = () => {
    const t = next();
    if (!t) throw new Error('unexpected end of expression');
    if (t.t === 'str') return t.v;
    if (t.t === 'op' && t.v === '(') { const v = or(); next(); return v; }
    if (t.t === 'op' && t.v === '!') return !truthy(primary());
    if (t.t === 'id') {
      if (peek()?.v === '(') {
        next(); next();
        if (t.v === 'always') return true;
        if (t.v === 'cancelled') return ctx.jobStatus === 'cancelled';
        if (t.v === 'success') return ctx.jobStatus === 'success';
        if (t.v === 'failure') return ctx.jobStatus === 'failure';
        throw new Error(`unsupported function ${t.v}`);
      }
      if (t.v === 'true') return true;
      if (t.v === 'false') return false;
      return lookup(t.v);
    }
    throw new Error(`unexpected token ${JSON.stringify(t)}`);
  };
  const eq = () => { let l = primary(); while (peek()?.v === '==' || peek()?.v === '!=') { const op = next().v; const r = primary(); l = op === '==' ? lower(l) === lower(r) : lower(l) !== lower(r); } return l; };
  const and = () => { let l = eq(); while (peek()?.v === '&&') { next(); const r = eq(); l = truthy(l) ? r : l; } return l; };
  const or = () => { let l = and(); while (peek()?.v === '||') { next(); const r = and(); l = truthy(l) ? l : r; } return l; };
  return or();
}
const hasStatusFn = (e) => /\b(always|success|failure|cancelled)\s*\(/.test(e);

/** Does the step run? No `if:` is success(); an `if:` without a status function is `success() && (...)`. */
export function stepRuns(s, ctx) {
  if (s.ifc === null) return ctx.jobStatus === 'success';
  const v = truthy(evalExpr(s.ifc, ctx));
  return hasStatusFn(s.ifc) ? v : ctx.jobStatus === 'success' && v;
}

function endsInExit1(s) {
  const m = /\n        run: \|\n((?:          .*\n?|\n)+)/.exec(`${s.body.join('\n')}\n`);
  if (!m) return false;
  const last = m[1].split('\n').filter((l) => l.trim() && !/^\s*#/.test(l)).at(-1);
  return !!last && /^          exit 1\s*$/.test(last);
}

/**
 * Simulates the job. scenario = {
 *   failN: [step numbers that exit non-zero when they run], fails: [ids or names, same], cancelN: [step numbers that end 'cancelled'],
 *   outputs: { id: { k: v } } set when the step runs, restoredHealthy: 'true'|'false' (the restored-revision check's verdict) }.
 * Returns { rows: [{ n, name, id, ran, outcome }], ctx }.
 */
export function simulate(steps, scenario) {
  const ctx = { steps: {}, jobStatus: 'success' };
  for (const s of steps) if (s.id) ctx.steps[s.id] = { outcome: 'skipped', outputs: {} };
  const rows = [];
  for (const s of steps) {
    const ran = stepRuns(s, ctx);
    let outcome = 'skipped';
    if (ran) {
      const named = (scenario.fails ?? []).some((f) => f === s.id || f === s.name || (s.name && s.name.startsWith(f)));
      if ((scenario.cancelN ?? []).includes(s.n)) outcome = 'cancelled';
      else outcome = named || (scenario.failN ?? []).includes(s.n) || endsInExit1(s) ? 'failure' : 'success';
      const outputs = { ...(scenario.outputs?.[s.id] ?? {}) };
      for (const m of s.body.join('\n').matchAll(/echo "(\w+)=\$\{\{ (.+?) \}\}" >> "\$GITHUB_OUTPUT"/g)) outputs[m[1]] = String(truthy(evalExpr(m[2], ctx)));
      if (s.id === 'restored_check') outputs.healthy = scenario.restoredHealthy ?? 'false';
      if (s.id && ctx.steps[s.id]) ctx.steps[s.id] = { outcome, outputs };
      if (outcome === 'cancelled') ctx.jobStatus = 'cancelled';
      else if (outcome === 'failure' && !s.coe && ctx.jobStatus !== 'cancelled') ctx.jobStatus = 'failure';
    }
    rows.push({ n: s.n, name: s.name, id: s.id, ran, outcome });
  }
  return { rows, ctx };
}

// ── helpers over the real file ──
const STEPS = parseSteps(WORKFLOW);
const stripClause = (text) => text.split(` ${CLAUSE}`).join('');
const WITHOUT = parseSteps(stripClause(WORKFLOW));
const onlySharedLines = (text, rep) => text.split('\n').map((l) => (l.includes("steps.health_check.outputs.healthy != 'true'") ? l.split(` ${CLAUSE}`).join(` ${rep}`) : l)).join('\n');
const TYPO = parseSteps(onlySharedLines(WORKFLOW, "&& steps.deploX.outcome != 'skipped'"));
const POSITIVE = parseSteps(onlySharedLines(WORKFLOW, "&& steps.change_begun.outputs.begun == 'true'"));
const idx = (steps, id) => steps.findIndex((s) => s.id === id);
const named = (steps, prefix) => steps.find((s) => s.name.startsWith(prefix));
const ran = (rows) => rows.filter((r) => r.ran).map((r) => r.n);
const ranNames = (rows) => rows.filter((r) => r.ran).map((r) => r.name);

const RE_CHAIN = /rollback|re-authenticate|Sev-1|restored revision/i;
const MUTATING = /Set-ContainerAppTraffic|Disable-ContainerAppRevision|Enable-ContainerAppRevision|New-ContainerAppRevision|Invoke-Ac2Rollback|az containerapp (revision )?(activate|deactivate|copy|update|create|restart)|az containerapp ingress traffic set|azure\/arm-deploy|az deployment (group|sub) create|gh issue create/;
const ALERT_OR_ROLLBACK_BODY = /Set-ContainerAppTraffic|Disable-ContainerAppRevision|Invoke-Ac2Rollback|gh issue create/;
const code = (s) => s.body.filter((l) => !/^\s*#/.test(l)).join('\n');
const CORE = {
  reauth: 'Re-authenticate before rollback',
  rollback: 'Rollback on failure',
  signal: 'Earlier-rollback signal (t/4309 C1)',
  restored: 'Verify the restored revision after a gate rollback (t/353)',
  sev1: 'Sev-1 alert — restored revision not serving after a gate rollback (t/353)',
};
const chainRan = (steps, rows) => Object.fromEntries(Object.entries(CORE).map(([k, p]) => [k, rows.find((r) => r.name.startsWith(p))?.ran === true]));
const signalFired = (ctx) => ctx.steps.earlier_rollback?.outputs?.fired;

// Steps allowed to RUN when a guard refuses (they match the chain regex or are always()-gated but do nothing to a revision).
const REFUSAL_ALLOWLIST = new Map([
  [CORE.signal, 'only echoes the shared expression into the `fired` output; with the clause it reads false'],
  ['Record the rollback target in the job summary (t/266 b)', 'informational: writes only the job summary, no revision or traffic command'],
  ['Capture current active revisions (traffic-pin + rollback targets)', 'read-only capture; it only reads revisions (its name mentions rollback targets)'],
]);

const GOOD = {
  current_revision: { revision: 'r-prod', staging_revision: 's-1' },
  new_revision: { revision: 'r-new' },
  health_check: { healthy: 'true' }, mount_probe: { ready: 'true' }, acceptance: { accepted: 'true' }, persona: { accepted: 'true' }, warm_gate: { warm: 'true' },
  deploy: { appUrl: 'https://app.example' },
};
const withOut = (over) => ({ ...GOOD, ...over });
const refusal = (n) => ({ failN: [n], outputs: { current_revision: GOOD.current_revision }, restoredHealthy: 'false' });

/** Scenarios from the apply on. `cancelApply` models a cancelled apply step. */
const AFTER_APPLY = [
  ['apply FAILS (ARM may still have created a revision)', { fails: ['deploy'], outputs: { current_revision: GOOD.current_revision }, restoredHealthy: 'false' }],
  ['apply CANCELLED', { cancelN: [idx(STEPS, 'deploy') + 1], outputs: { current_revision: GOOD.current_revision }, restoredHealthy: 'false' }],
  ['cleanup of stale revisions fails', { fails: ['Cleanup stale revisions'], outputs: { current_revision: GOOD.current_revision, deploy: GOOD.deploy }, restoredHealthy: 'true' }],
  ['new-revision step fails midway (no output)', { fails: ['new_revision'], outputs: { current_revision: GOOD.current_revision, deploy: GOOD.deploy }, restoredHealthy: 'true' }],
  ['health check unhealthy', { outputs: withOut({ health_check: { healthy: 'false' } }), restoredHealthy: 'true' }],
  ['mount probe not ready', { outputs: withOut({ mount_probe: { ready: 'false' } }), restoredHealthy: 'true' }],
  ['acceptance rejects', { outputs: withOut({ acceptance: { accepted: 'false' } }), restoredHealthy: 'true' }],
  ['persona rejects', { outputs: withOut({ persona: { accepted: 'false' } }), restoredHealthy: 'true' }],
  ['warm-gate cold', { outputs: withOut({ warm_gate: { warm: 'false' } }), restoredHealthy: 'true' }],
  ['gate rollback, restored revision NOT serving (a true Sev-1)', { outputs: withOut({ acceptance: { accepted: 'false' } }), restoredHealthy: 'false' }],
  ['all gates pass, AC2 fails', { outputs: withOut({ ac2: { failed: 'true' } }), fails: ['ac2'], restoredHealthy: 'true' }],
  ['everything passes', { outputs: withOut({ ac2: { failed: 'false' } }), restoredHealthy: 'true' }],
];

/** Problems a text variant has with the refusal arm (rollback chain running when a pre-apply step fails). */
function refusalChainRuns(steps) {
  const dep = idx(steps, 'deploy');
  const bad = [];
  for (const s of steps.slice(0, dep)) {
    if (s.coe) continue;
    const { rows, ctx } = simulate(steps, refusal(s.n));
    const c = chainRan(steps, rows);
    if (c.reauth || c.rollback || c.restored || c.sev1 || signalFired(ctx) === 'true') bad.push(s.name);
  }
  return bad;
}
/** Does a variant keep today's behaviour (the stripped file's ran-set) in every after-the-apply scenario? Returns the scenario names that differ. */
function afterApplyDiffs(steps) {
  return AFTER_APPLY.filter(([, sc]) => ran(simulate(steps, sc).rows).join() !== ran(simulate(WITHOUT, sc).rows).join()).map(([n]) => n);
}

// ── (a) the evaluator itself ──
const MINI = `jobs:
  deploy:
    steps:
      - name: A
        id: a
        run: |
          echo hi
      - name: B (no if)
        id: b
        run: echo b
      - name: C always
        id: c
        if: always()
        run: echo c
      - name: D reads an output, no status function
        id: d
        if: steps.a.outputs.x != 'y'
        run: echo d
      - name: E failure only
        id: e
        if: failure()
        run: echo e
      - name: F cancelled only
        id: f
        if: cancelled()
        run: echo f
`;
const miniRows = (sc) => Object.fromEntries(simulate(parseSteps(MINI), sc).rows.map((r) => [r.id, r.outcome]));

test('t/960 evaluator: an unknown step id reads null, so `!= skipped` is TRUE (a broken reference fails toward running the rollback)', () => {
  const ctx = { steps: { a: { outcome: 'success', outputs: {} } }, jobStatus: 'success' };
  assert.equal(evalExpr('steps.nope.outcome', ctx), null);
  assert.equal(evalExpr("steps.nope.outcome != 'skipped'", ctx), true);
  assert.equal(evalExpr("steps.nope.outputs.x == ''", ctx), true, 'null compares as the empty string');
  assert.equal(evalExpr("steps.a.outputs.missing != 'true'", ctx), true, 'a known step with no such output reads empty');
});

test('t/960 evaluator: == and != compare strings case-insensitively; && and || and ! and parentheses behave', () => {
  const ctx = { steps: {}, jobStatus: 'success' };
  assert.equal(evalExpr("'True' == 'true'", ctx), true);
  assert.equal(evalExpr("'a' != 'A'", ctx), false);
  assert.equal(evalExpr("('a' == 'b' || 'c' == 'c') && !('x' == 'y')", ctx), true);
  assert.equal(evalExpr("${{ always() && 'a' == 'a' }}", ctx), true, 'a ${{ }} wrapper is stripped');
});

test('t/960 evaluator: after a failure a skipped step reports outcome skipped; no `if:` and an `if:` without a status function are wrapped in success(); always() and failure() run', () => {
  const o = miniRows({ failN: [1] });
  assert.deepEqual(o, { a: 'failure', b: 'skipped', c: 'success', d: 'skipped', e: 'success', f: 'skipped' });
  const ok = miniRows({});
  assert.deepEqual(ok, { a: 'success', b: 'success', c: 'success', d: 'success', e: 'skipped', f: 'skipped' });
});

test('t/960 evaluator: a CANCELLED step makes the job status cancelled: always() and cancelled() steps still run, success() and failure() steps do not, and its outcome reads cancelled', () => {
  const o = miniRows({ cancelN: [1] });
  assert.deepEqual(o, { a: 'cancelled', b: 'skipped', c: 'success', d: 'skipped', e: 'skipped', f: 'success' });
  const { ctx } = simulate(parseSteps(MINI), { cancelN: [1] });
  assert.equal(ctx.steps.a.outcome, 'cancelled');
  assert.equal(evalExpr("steps.a.outcome != 'skipped'", ctx), true);
});

test('t/960 parser: the real deploy job parses, with the steps the design names', () => {
  assert.ok(STEPS.length > 50, `parsed ${STEPS.length} steps`);
  for (const p of [CORE.reauth, CORE.rollback, CORE.signal, CORE.restored, CORE.sev1, 'Refuse to deploy a commit older', 'Deploy Bicep template']) assert.ok(named(STEPS, p), `step '${p}' exists`);
});

// ── (b) the GUARD-REFUSAL ARM, generic: EVERY step before the apply, failing ──
test('t/960 guard refusal: for EVERY step before the Bicep apply, if it fails: no Re-authenticate, no Rollback, fired == false, no Verify-restored, no Sev-1, and nothing that touches traffic or opens an issue runs', () => {
  const dep = idx(STEPS, 'deploy');
  assert.ok(dep > 10);
  const tested = [];
  for (const s of STEPS.slice(0, dep)) {
    if (s.coe) continue; // a warn-only step cannot refuse a deploy: the job carries on to the apply
    tested.push(s.name);
    const { rows, ctx } = simulate(STEPS, refusal(s.n));
    assert.equal(ctx.steps.deploy.outcome, 'skipped', `${s.name}: the apply never started`);
    const c = chainRan(STEPS, rows);
    assert.deepEqual(c, { reauth: false, rollback: false, signal: c.signal, restored: false, sev1: false }, `${s.name}: the rollback chain must not run`);
    if (c.signal) assert.equal(signalFired(ctx), 'false', `${s.name}: the signal step may run but must report fired=false`);
    for (const r of rows) {
      if (!r.ran) continue;
      const step = STEPS[r.n - 1];
      const chainLike = RE_CHAIN.test(step.name) || ALERT_OR_ROLLBACK_BODY.test(code(step));
      if (chainLike) assert.ok(REFUSAL_ALLOWLIST.has(step.name), `${s.name} failing: step '${step.name}' ran, but it looks like a rollback/alert step and is not allowlisted. Give it the condition \`steps.deploy.outcome != 'skipped'\` (or derive it from earlier_rollback.fired), or add it to REFUSAL_ALLOWLIST with a reason.`);
    }
  }
  // the four guards the ticket names are in the loop, so a rename cannot silently drop their coverage
  for (const p of ['Refuse to deploy a commit older', 'Overshoot bound gate', 'Preflight staging data account', 'Preview Bicep changes (what-if)']) {
    assert.ok(tested.some((n) => n.startsWith(p)), `guard '${p}' is covered by the generic loop`);
  }
  assert.ok(tested.length >= 8, `tested ${tested.length} steps`);
});

test('t/960 guard refusal, arm "apply outcome skipped": a pre-apply guard refuses -> no Re-authenticate, no Rollback, fired false, no Sev-1 (and the job is still red from the guard)', () => {
  const guard = named(STEPS, 'Refuse to deploy a commit older');
  const { rows, ctx } = simulate(STEPS, refusal(guard.n));
  assert.deepEqual(chainRan(STEPS, rows), { reauth: false, rollback: false, signal: true, restored: false, sev1: false });
  assert.equal(signalFired(ctx), 'false');
  assert.equal(ctx.jobStatus, 'failure');
  assert.equal(ctx.steps.deploy.outcome, 'skipped');
});

// ── (c) AFTER the apply: today's behaviour, exactly ──
test('t/960 after the apply: in every scenario the steps that run are EXACTLY those of the file with the clause stripped (today\'s behaviour)', () => {
  assert.equal(AFTER_APPLY.length, 12);
  assert.deepEqual(afterApplyDiffs(STEPS), []);
});

test('t/960 apply outcome FAILURE: the whole chain runs as today (Re-authenticate, Rollback, fired true, Verify-restored, Sev-1 because the Bicep output URL is empty)', () => {
  const sc = AFTER_APPLY[0][1];
  const { rows, ctx } = simulate(STEPS, sc);
  assert.equal(ctx.steps.deploy.outcome, 'failure');
  assert.deepEqual(chainRan(STEPS, rows), { reauth: true, rollback: true, signal: true, restored: true, sev1: true });
  assert.equal(signalFired(ctx), 'true');
  assert.deepEqual(chainRan(WITHOUT, simulate(WITHOUT, sc).rows), { reauth: true, rollback: true, signal: true, restored: true, sev1: true }, 'identical to today');
});

test('t/960 apply outcome CANCELLED: the always() chain still runs as today, and the apply outcome reads cancelled (not skipped)', () => {
  const sc = AFTER_APPLY[1][1];
  const { rows, ctx } = simulate(STEPS, sc);
  assert.equal(ctx.steps.deploy.outcome, 'cancelled');
  assert.equal(ctx.jobStatus, 'cancelled');
  assert.deepEqual(chainRan(STEPS, rows), { reauth: true, rollback: true, signal: true, restored: true, sev1: true });
  assert.equal(signalFired(ctx), 'true');
  assert.equal(ran(rows).join(), ran(simulate(WITHOUT, sc).rows).join(), 'identical to today');
});

test('t/960 apply outcome SUCCESS then a later failure: a gate failure and a failed new-revision step keep the rollback exactly as today; a true Sev-1 still fires', () => {
  for (const [name, sc] of AFTER_APPLY.filter(([n]) => /acceptance rejects|new-revision step fails|NOT serving/.test(n))) {
    const { rows, ctx } = simulate(STEPS, sc);
    assert.equal(ctx.steps.deploy.outcome, 'success', name);
    const c = chainRan(STEPS, rows);
    assert.equal(c.reauth && c.rollback && c.signal && c.restored, true, `${name}: the chain runs`);
    assert.equal(signalFired(ctx), 'true', name);
    assert.equal(c.sev1, /NOT serving/.test(name), `${name}: Sev-1 only when the restored revision is not verified serving`);
    assert.equal(ran(rows).join(), ran(simulate(WITHOUT, sc).rows).join(), `${name}: identical to today`);
  }
});

test('t/960 the other pre-apply failures (capture, login) already ran no rollback today (current_revision is empty) and still do not', () => {
  for (const p of ['Log in to Azure', 'Capture current active revisions']) {
    const s = named(STEPS, p);
    const sc = { failN: [s.n], outputs: {}, restoredHealthy: 'false' };
    for (const steps of [STEPS, WITHOUT]) assert.deepEqual(chainRan(steps, simulate(steps, sc).rows), { reauth: false, rollback: false, signal: true, restored: false, sev1: false }, p);
  }
});

// ── (d) INCIDENT REPLAY: run 45704733353, the downgrade guard refused (UI step 9) ──
const INCIDENT_RAN = [
  'Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  'Wait for a concurrent staging deploy to finish (t/4194 SO C1)',
  'Show resolved image (digest-pinned, from preflight)',
  'Log in to Azure',
  'Check sign-in secret drift (warn-only — t/4288)',
  'Validate auth config — tokenStore safety (warn-only — t/4133)',
  'Capture current active revisions (traffic-pin + rollback targets)',
  'Refuse to deploy a commit older than the one running in prod (t/4194 prevention)',
  'Re-authenticate before rollback',
  'Rollback on failure',
  'Earlier-rollback signal (t/4309 C1)',
  'Verify the restored revision after a gate rollback (t/353)',
  'Sev-1 alert — restored revision not serving after a gate rollback (t/353)',
  'Prod/staging digest parity (warn-only, t/4194 prevention item 3)',
  "ALLOWED_ORIGINS matches each app's own ingress FQDN (warn-only, t/4407 — SO follow-up to",
  'Staging CLI-only env var drift (warn-only, t/4728 — a prod Bicep apply can silently wipe a CLI override)',
  'Record the rollback target in the job summary (t/266 b)',
];
const incident = () => ({ failN: [named(STEPS, 'Refuse to deploy a commit older').n], outputs: { current_revision: { revision: 'deploy-7e6241b-11212', staging_revision: 'x' } }, restoredHealthy: 'false' });
// Steps added AFTER run 45704733353 that run unconditionally on every path, excluded by exact name so the
// replay stays strict for every other step (t/1252: the log-masking step is first in the job).
const ADDED_AFTER_INCIDENT = new Set(["Mask elements of the identity secrets in this job's log (t/1252)"].map((n) => n.slice(0, 70)));
const norm = (s) => s.slice(0, 70);
const ranReplay = (rows) => ranNames(rows).map(norm).filter((n) => !ADDED_AFTER_INCIDENT.has(n));

test('t/960 incident replay: with the clause STRIPPED (today\'s expression) the downgrade-guard refusal runs the whole chain and exactly the steps the real run 45704733353 ran (it reproduces #5552)', () => {
  const { rows, ctx } = simulate(WITHOUT, incident());
  assert.deepEqual(chainRan(WITHOUT, rows), { reauth: true, rollback: true, signal: true, restored: true, sev1: true });
  assert.equal(signalFired(ctx), 'true');
  assert.deepEqual(ranReplay(rows).sort(), INCIDENT_RAN.map(norm).sort(), 'the model predicts the real run\'s step set');
});

test('t/960 incident replay: with the clause present the same refusal runs no Re-authenticate, no Rollback, no Verify-restored, no Sev-1, and fired is false', () => {
  const { rows, ctx } = simulate(STEPS, incident());
  assert.deepEqual(chainRan(STEPS, rows), { reauth: false, rollback: false, signal: true, restored: false, sev1: false });
  assert.equal(signalFired(ctx), 'false');
  const missing = INCIDENT_RAN.map(norm).filter((n) => !ranReplay(rows).includes(n));
  assert.deepEqual(missing.map((n) => n.slice(0, 30)), ['Re-authenticate before rollback', 'Rollback on failure', 'Verify the restored revision after a ', 'Sev-1 alert — restored revision not se'].map((n) => n.slice(0, 30)), 'exactly the four chain steps stop running; the signal and the informational steps still do');
});

// ── (e) THE STRUCTURE TEST: every rollback / re-authenticate / Sev-1 step is classified, and its class is true ──
const CLASSES = new Map([
  [CORE.reauth, 'direct'],
  [CORE.rollback, 'direct'],

  [CORE.signal, 'direct'],
  [CORE.restored, 'derived'],
  [CORE.sev1, 'derived'],
  ['Fail if unhealthy (no previous revision to rollback to)', 'after-gates'],
  ['Record the rollback target in the job summary (t/266 b)', 'informational'],
  ['Capture current active revisions (traffic-pin + rollback targets)', 'readonly'],
  ['Cleanup stale revisions', 'success-path'],
  ['Shift traffic to new revision', 'success-path'],
  ['AC2 rollback verdict (t/4309 C1)', 'ac2'],
  ['Re-authenticate before AC2 rollback (t/4309)', 'ac2'],
  ['Rollback for AC2 failure (t/4309 C2, C3a)', 'ac2'],
  ['Ops-alert — AC2 rollback succeeded (t/4309, informational)', 'ac2'],
  ['Sev-1 alert — AC2 failure could not be resolved by rollback (t/4309)', 'ac2'],
]);

/** The expression a step's gating text carries: its `if:`, or for the signal step the `fired=${{ ... }}` echo. */
const gatingText = (s) => (s.id === 'earlier_rollback' ? (/fired=\$\{\{ (.+?) \}\}/.exec(s.body.join('\n'))?.[1] ?? '') : (s.ifc ?? ''));

/** Problems with the classification of the deploy job's chain steps in `steps`. */
function classificationProblems(steps) {
  const problems = [];
  const matching = steps.filter((s) => RE_CHAIN.test(s.name) || ALERT_OR_ROLLBACK_BODY.test(code(s)));
  for (const s of matching) {
    const cls = [...CLASSES.entries()].find(([n]) => s.name.startsWith(n))?.[1];
    if (!cls) { problems.push(`step '${s.name}' looks like a rollback/re-authenticate/Sev-1/alert step but is NOT classified: add it to CLASSES, and give it the condition \`steps.deploy.outcome != 'skipped'\` ('direct'), derive it from steps.earlier_rollback.outputs.fired ('derived'), or explain why it cannot run before the apply`); continue; }
    const g = gatingText(s);
    if (cls === 'direct' && !g.includes(CLAUSE.replace(/^&& /, ''))) problems.push(`step '${s.name}' is 'direct' but its condition lacks \`steps.deploy.outcome != 'skipped'\``);
    if (cls === 'derived' && !g.includes("steps.earlier_rollback.outputs.fired == 'true'")) problems.push(`step '${s.name}' is 'derived' but its if: does not read steps.earlier_rollback.outputs.fired == 'true'`);
    if (cls === 'ac2' && !/steps\.(ac2|ac2_verdict|ac2_rollback|ac2_recheck_verdict)\./.test(g)) problems.push(`step '${s.name}' is 'ac2' but its if: is not keyed on steps.ac2*/ac2_verdict/ac2_rollback outputs`);
    if (cls === 'ac2' && /steps\.health_check/.test(g)) problems.push(`step '${s.name}' is 'ac2' but reads health_check, whose absent output reads as 'not healthy'`);
    if (cls === 'after-gates' && !g.includes("steps.health_check.outcome == 'success'")) problems.push(`step '${s.name}' is 'after-gates' but its if: does not require steps.health_check.outcome == 'success'`);
    if (cls === 'readonly' && MUTATING.test(code(s))) problems.push(`step '${s.name}' is 'readonly' but it calls a mutating command`);
    if (cls === 'success-path' && (s.ifc === null ? false : hasStatusFn(s.ifc))) problems.push(`step '${s.name}' is 'success-path' but its if: has a status function, so it can run after a failure`);
    if (cls === 'informational' && !(code(s).includes('GITHUB_STEP_SUMMARY') && !MUTATING.test(code(s)))) problems.push(`step '${s.name}' is 'informational' but it does more than write the job summary`);
  }
  for (const n of CLASSES.keys()) if (!steps.some((s) => s.name.startsWith(n))) problems.push(`CLASSES names '${n}' but no such step exists (renamed or removed: review the table)`);
  return problems;
}

test('t/960 structure: every rollback / re-authenticate / Sev-1 / alert step of the deploy job is classified, and its class is true of the real step', () => {
  assert.deepEqual(classificationProblems(STEPS), []);
  assert.ok(STEPS.filter((s) => RE_CHAIN.test(s.name)).length >= 10, 'the table covers the real chain');
});

test('t/960 structure red arm: a rollback step added without the condition, an unclassified step, a missing clause and a stale table entry are each caught', () => {
  const base = WORKFLOW;
  const added = base.replace('      - name: Re-authenticate before rollback\n', "      - name: Second rollback pass (added later)\n        if: always() && steps.health_check.outputs.healthy != 'true'\n        run: echo x\n\n      - name: Re-authenticate before rollback\n");
  assert.notEqual(added, base);
  assert.ok(classificationProblems(parseSteps(added)).some((p) => /Second rollback pass.*NOT classified/.test(p)));
  assert.ok(refusalChainRuns(parseSteps(added.replace('Second rollback pass (added later)', 'Pass (added later)'))).length === 0, 'a step that does not look like a rollback step is not what this arm catches');
  const noClause = base.split('\n').map((l) => (l.includes('if: always() && (steps.health_check') && l.includes(CLAUSE) ? l.replace(` ${CLAUSE}`, '') : l)).join('\n');
  assert.ok(classificationProblems(parseSteps(noClause)).some((p) => /is 'direct' but its condition lacks/.test(p)));
  assert.ok(classificationProblems(parseSteps(base.replace('name: Record the rollback target in the job summary (t/266 b)', 'name: Record the revision target in the job summary'))).some((p) => /CLASSES names 'Record the rollback target/.test(p)));
});

test('t/960 generic arm red: a new rollback-like step WITHOUT the condition makes the guard-refusal arm fail (it would run on a refusal)', () => {
  const added = WORKFLOW.replace('      - name: Re-authenticate before rollback\n', "      - name: Second rollback pass (added later)\n        if: always() && steps.current_revision.outputs.revision != ''\n        run: |\n          Set-ContainerAppTraffic -RevisionName x\n\n      - name: Re-authenticate before rollback\n");
  const steps = parseSteps(added);
  const guard = named(steps, 'Refuse to deploy a commit older');
  const { rows } = simulate(steps, refusal(guard.n));
  const offender = rows.find((r) => r.ran && r.name.startsWith('Second rollback pass'));
  assert.ok(offender, 'the added step runs on a refusal');
  assert.ok(ALERT_OR_ROLLBACK_BODY.test(code(steps[offender.n - 1])) && !REFUSAL_ALLOWLIST.has(offender.name), 'and the generic arm flags it (chain-like and not allowlisted)');
});

// ── (f) PINS ──
const SHARED_LINES = (text) => text.split('\n').filter((l) => l.includes("steps.health_check.outputs.healthy != 'true'") && l.includes("steps.current_revision.outputs.revision != ''"));
const exprOf = (line) => { const i = line.indexOf('(steps.health_check.outputs.healthy'); return line.slice(i).replace(/ \}\}.*$/, '').trim(); };

/** Problems with the pins on a workflow text. */
function pinProblems(text) {
  const p = [];
  const steps = parseSteps(text);
  const deploys = steps.filter((s) => s.id === 'deploy');
  if (deploys.length !== 1) { p.push(`id: deploy must exist exactly once (found ${deploys.length})`); return p; }
  const d = deploys[0];
  if (d.ifc !== null) p.push('the Bicep apply step must have no if: (a step that can be skipped on purpose breaks the clause)');
  if (d.coe) p.push('the Bicep apply step must not be continue-on-error');
  const firstMut = steps.findIndex((s) => MUTATING.test(code(s)));
  if (firstMut !== steps.indexOf(d)) p.push(`the first step that calls a mutating command must be the Bicep apply (it is step ${firstMut + 1}: ${steps[firstMut]?.name}); move the boundary or the apply`);
  const lines = text.split('\n').filter((l) => l.includes(CLAUSE));
  if (lines.length !== 3) p.push(`the clause must appear on exactly 3 lines (the two ifs and the signal echo), found ${lines.length}`);
  const shared = SHARED_LINES(text);
  if (shared.length !== 3) p.push(`the shared gate expression must appear on exactly 3 lines, found ${shared.length}`);
  else if (new Set(shared.map(exprOf)).size !== 1) p.push('the three shared gate expressions are not identical');
  if (!shared.every((l) => l.includes(CLAUSE))) p.push('every shared gate expression must end with the clause');
  const ids = new Set(steps.map((s) => s.id).filter(Boolean));
  for (const m of text.matchAll(/steps\.([A-Za-z0-9_-]+)\.outcome != 'skipped'/g)) if (!ids.has(m[1])) p.push(`the clause names step id '${m[1]}', which does not exist`);
  return p;
}

test('t/960 pins: the Bicep apply is unique, unconditional, not continue-on-error and the first mutating step; the clause is on exactly three identical expressions and names a real id', () => {
  assert.deepEqual(pinProblems(WORKFLOW), []);
});

test('t/960 pins red arm: a typo\'d id, a 4th clause, a dropped clause, an if: on the apply and an earlier mutating step are each caught', () => {
  const typo = onlySharedLines(WORKFLOW, "&& steps.deploX.outcome != 'skipped'");
  assert.ok(pinProblems(typo).some((x) => /names step id 'deploX'/.test(x)));
  const fourth = WORKFLOW.replace("if: always() && steps.current_revision.outputs.revision != ''\n", `if: always() && steps.current_revision.outputs.revision != '' ${CLAUSE}\n`);
  assert.ok(pinProblems(fourth).some((x) => /exactly 3 lines/.test(x)));
  const dropped = WORKFLOW.replace(` ${CLAUSE}`, '');
  assert.ok(pinProblems(dropped).some((x) => /exactly 3 lines|every shared gate expression/.test(x)));
  const iff = WORKFLOW.replace('        id: deploy\n', "        id: deploy\n        if: steps.current_revision.outputs.revision != ''\n");
  assert.ok(pinProblems(iff).some((x) => /no if:/.test(x)));
  const earlier = WORKFLOW.replace('      - name: Preview Bicep changes (what-if)\n', '      - name: Early change (added later)\n        run: |\n          Set-ContainerAppTraffic -RevisionName x\n\n      - name: Preview Bicep changes (what-if)\n');
  assert.ok(pinProblems(earlier).some((x) => /first step that calls a mutating command/.test(x)));
});

// ── the failure DIRECTION of the design, asserted on variants of the real file ──
test('t/960 failure direction: a TYPO\'d step id fails the refusal arm (the old chain runs) but keeps every after-the-apply scenario; a positive hand-written output keeps the refusal arm but SILENTLY SKIPS the rollback on a real failure', () => {
  assert.deepEqual(refusalChainRuns(STEPS), []);
  assert.ok(refusalChainRuns(TYPO).length > 0, 'a broken reference fails toward running the rollback, so the refusal arm goes red');
  assert.deepEqual(afterApplyDiffs(TYPO), [], 'and a real failure still rolls back');
  assert.deepEqual(refusalChainRuns(POSITIVE), [], 'the positive form passes the refusal arm');
  const diffs = afterApplyDiffs(POSITIVE);
  assert.ok(diffs.length > 0, 'but it changes today\'s behaviour after the apply');
  assert.ok(diffs.some((n) => /acceptance rejects/.test(n)), 'a real gate failure no longer rolls back: the dangerous direction this design rejects');
});

test('t/960 stripped copy: removing the clause reproduces today (the refusal arm is red on it), so the arms above have teeth', () => {
  assert.ok(refusalChainRuns(WITHOUT).length >= 4, `the stripped file runs the chain for ${refusalChainRuns(WITHOUT).length} pre-apply refusals`);
});
