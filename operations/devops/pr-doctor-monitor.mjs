// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2136 (TL p/9#1792, from t/2134): a monitoring workflow that is RED tells its owner within a day. health-monitor.yml's staging-role-drift job was red for about 8 days and nobody was told.
//
// The unit is the JOB, not the run. health-monitor.yml's jobs run on different crons and are SKIPPED on the others, so a run can conclude `success` while one job is still red
// (12-12 08:41Z: skipped x1, success x5; 21:01Z: failure x1). So: a job's `failure` starts or continues its streak, its `success` clears it, and `skipped` (or cancelled, or absent) says nothing.
//
// State lives in the PR doctor's ledger (`ledger.monitors[file][job] = { since: {id, url, at, atLeast}, step, pings: [iso...] }`), not in a second file. Pings go through the doctor's one `ping` helper and its
// one valve (MAX_ACTIONS_PER_DAY, shared with the PR pings; there is no second budget). One ping when a job is red and unpinged, ONE more after 24 h if it is still red, never a third.
// Fail open to noise, never to silence: an unreadable run list or job list is a WARN and changes NOTHING (it is never read as green).

export const MONITORED_WORKFLOWS = Object.freeze(['health-monitor.yml']);
export const MONITOR_REPING_HOURS = 24;
export const MONITOR_MAX_PINGS = 2;
export const MONITOR_WALK_CAP = 30;           // earlier runs read once, when a streak is first seen, to find its real start
export const MONITOR_RUNS_READ = 50;

// Owners by job name. Anything not listed (and every NEW job) goes to the DevOps Lead, which is the safe default. DeployAzure owns main.bicep, which staging-role-drift reads.
export const MONITOR_OWNER_IDS = Object.freeze({
  'DevOps Lead': 'cad2074a-520d-414b-a665-d505a9d24de5',
  DeployAzure: 'd5e8998c-084e-4e10-85d5-04e7fa7ee3af',
});
export const MONITOR_JOB_OWNERS = Object.freeze({ 'staging-role-drift': 'DeployAzure' });
export const monitorOwnerOf = (job) => (MONITOR_JOB_OWNERS[job] && MONITOR_OWNER_IDS[MONITOR_JOB_OWNERS[job]] ? MONITOR_JOB_OWNERS[job] : 'DevOps Lead');

const safeName = (s) => String(s ?? '').replace(/[^A-Za-z0-9._()/ -]/g, '?').slice(0, 60);
const RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/\d+$/;
const safeUrl = (u, id) => (RUN_URL.test(String(u ?? '')) ? u : `run ${Number(id) || '?'}`);
const day = (iso) => (Number.isNaN(Date.parse(iso)) ? '?' : new Date(iso).toISOString().slice(0, 10));
const hoursSince = (iso, nowMs) => (nowMs - Date.parse(iso)) / 3600000;

/** PURE. Is `monitors` (the ledger's optional field) usable? null when it is, else the reason. */
export function monitorsProblem(monitors) {
  if (monitors === undefined) return null;
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!obj(monitors)) return 'monitors is not an object';
  for (const [file, jobs] of Object.entries(monitors)) {
    if (!/^[A-Za-z0-9._-]{1,60}\.ya?ml$/.test(file)) return 'a monitored workflow name has an unexpected shape';
    if (!obj(jobs)) return 'a monitored workflow entry is not an object';
    for (const [job, st] of Object.entries(jobs)) {
      if (typeof job !== 'string' || !job || job.length > 120) return 'a monitored job name has an unexpected shape';
      if (!obj(st) || !obj(st.since) || Number.isNaN(Date.parse(st.since.at))) return 'a monitored job has no valid streak start';
      if (!Array.isArray(st.pings) || st.pings.length > MONITOR_MAX_PINGS || st.pings.some((p) => typeof p !== 'string' || Number.isNaN(Date.parse(p)))) return 'a monitored job has an invalid ping list';
    }
  }
  return null;
}

/**
 * PURE. One monitored workflow, one sweep. `obs`: { ok: true, run: { id, url, at }, jobs: [{ name, conclusion, step }], since: { [job]: { id, url, at, atLeast } } } as monitorRunOf returns it
 * (`since` only for jobs that are newly red). `prev`: the ledger's state for this workflow ({ [job]: state }). Returns { state, actions }: the next state for the workflow, and the pings due.
 */
export function planMonitor(file, obs, prev, nowMs) {
  const state = { ...(prev ?? {}) };
  for (const j of obs.jobs ?? []) {
    if (j.conclusion === 'failure') {
      const start = state[j.name]?.since ?? obs.since?.[j.name] ?? { id: obs.run.id, url: obs.run.url, at: obs.run.at, atLeast: true };
      state[j.name] = { since: start, step: j.step ?? state[j.name]?.step ?? null, pings: state[j.name]?.pings ?? [], runUrl: obs.run.url, runId: obs.run.id };
    } else if (j.conclusion === 'success') {
      delete state[j.name];   // green clears the streak
    }
    // skipped / cancelled / anything else: no information, the state stays as it was
  }
  const due = new Map();   // `${owner}|${kind}` -> { owner, kind, jobs: [] }
  for (const [name, st] of Object.entries(state)) {
    const n = st.pings.length;
    const kind = n === 0 ? 'first' : n === 1 && hoursSince(st.pings[0], nowMs) >= MONITOR_REPING_HOURS ? 'again' : null;
    if (!kind) continue;
    const owner = monitorOwnerOf(name);
    const k = `${owner}|${kind}`;
    if (!due.has(k)) due.set(k, { owner, kind, jobs: [] });
    due.get(k).jobs.push(name);
  }
  const actions = [];
  for (const { owner, kind, jobs } of due.values()) {
    jobs.sort();
    const lines = jobs.map((name) => {
      const st = state[name];
      return `${safeName(name)}${st.step ? ` (step ${safeName(st.step)})` : ''}, red ${st.since.atLeast ? 'since AT LEAST' : 'since'} ${day(st.since.at)}, first red run ${safeUrl(st.since.url, st.since.id)}, newest ${safeUrl(st.runUrl, st.runId)}`;
    });
    const need = kind === 'first'
      ? `${file} on main is RED: ${lines.join('; ')}. You are named as the owner of ${jobs.length === 1 ? 'this job' : 'these jobs'} (the doctor's map; the default is the DevOps Lead). If it is still red in ${MONITOR_REPING_HOURS} h you get one more ping; a green run of the job clears it.`
      : `${file} on main is STILL RED after ${MONITOR_REPING_HOURS} h (this is the last ping of this streak): ${lines.join('; ')}.`;
    actions.push({ pr: null, head: String(obs.run.id), class: 'monitor-red', action: 'ping', key: `monitor-red@${file.replace(/\.ya?ml$/, '')}:${owner.replace(/\s+/g, '-')}:${kind}`, reason: `${file} job(s) red: ${jobs.join(', ')}`, acting: false, mode: 'ping', to: MONITOR_OWNER_IDS[owner], template: 'ping-monitor-red', need, monitor: true, file, jobs, owner, kind });
  }
  return { state, actions };
}

/** PURE. The workflow's state after the sends: a ping that WAS sent is stamped on each of its jobs; a failed send is not (the next sweep retries). */
export function applyMonitorPings(state, sentJobs, nowMs) {
  const at = new Date(nowMs).toISOString();
  const next = {};
  for (const [name, st] of Object.entries(state)) next[name] = sentJobs.includes(name) ? { ...st, pings: [...st.pings, at] } : st;
  return next;
}

/**
 * IMPURE (gh read). The newest completed runs of workflow `file` on main and the jobs of the newest. For a job that is red now and has NO state yet, earlier runs are read (newest first, at most
 * MONITOR_WALK_CAP) to find where its streak really began: its `success` ends the walk, its `failure` moves the start back, skipped or absent runs are passed over; if the walk ends without a
 * success the start is marked atLeast. A job with state is not walked again. Any failed read is { ok: false, reason }: never green.
 */
export function monitorRunOf(repo, ghRead, file, prev = {}, { branch = 'main' } = {}) {
  try {
    const runs = JSON.parse(ghRead(['api', `repos/${repo}/actions/workflows/${file}/runs?branch=${branch}&status=completed&per_page=${MONITOR_RUNS_READ}`, '--jq', '[.workflow_runs[] | select(.conclusion == "success" or .conclusion == "failure") | {id, url: .html_url, at: .created_at}]']));
    if (!Array.isArray(runs)) throw new Error('the run list was not a list');
    if (!runs.length) return { ok: true, run: null, jobs: [], since: {} };
    const jobsOf = (id) => {
      const out = JSON.parse(ghRead(['api', `repos/${repo}/actions/runs/${id}/jobs?per_page=100`, '--jq', '[.jobs[] | {name, conclusion, step: ([.steps[]? | select(.conclusion == "failure") | .name][0] // null)}]']));
      if (!Array.isArray(out)) throw new Error('the jobs reply was not a list');
      return out.map((j) => ({ name: String(j.name), conclusion: j.conclusion == null ? null : String(j.conclusion), step: j.step == null ? null : String(j.step) }));
    };
    const run = runs[0];
    const jobs = jobsOf(run.id);
    const since = {};
    const cache = new Map();
    for (const j of jobs) {
      if (j.conclusion !== 'failure' || prev?.[j.name]) continue;
      let start = run;
      let ended = false;
      const limit = Math.min(runs.length - 1, MONITOR_WALK_CAP);
      for (let i = 1; i <= limit; i += 1) {
        if (!cache.has(runs[i].id)) cache.set(runs[i].id, jobsOf(runs[i].id));
        const same = cache.get(runs[i].id).find((x) => x.name === j.name);
        if (!same || (same.conclusion !== 'success' && same.conclusion !== 'failure')) continue;
        if (same.conclusion === 'success') { ended = true; break; }
        start = runs[i];
      }
      since[j.name] = { id: start.id, url: start.url, at: start.at, atLeast: !ended };
    }
    return { ok: true, run: { id: run.id, url: run.url, at: run.at }, jobs, since };
  } catch (e) { return { ok: false, reason: String(e?.message ?? e).split(/\r?\n/)[0] }; }
}
