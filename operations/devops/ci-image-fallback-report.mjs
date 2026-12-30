#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3213 (t/2381 P5; design t/3213#2, Lead changes t/3213#3): counts, per image and per UTC day, the CI jobs that warned CI-IMAGE-FALLBACK, and opens one
// ticket when an image has fallen back on 3 days running. The daily batching report runs this as a CHILD with a time limit, so it can never stop or delay
// that report's message beyond the limit (change 6). Reads job annotations only, no logs. DRY RUN unless --send: no state is written and no ticket opened.
//
// A day's state per image: `fallback` (seen at least once; unreadable evidence never takes it back), `unknown` (something was not read, or a run was still
// going), `not-used` (everything was read and no job probed the image), `clean`. `unknown` and `not-used` neither count nor reset; 3 days of `unknown`
// is a fault of this report, `not-used` never is.
// LIMIT: a pull where every source fails is a failed job, not a fallback, and is not counted here.
//
// Usage: node operations/devops/ci-image-fallback-report.mjs [--repo owner/name] [--day YYYY-MM-DD] [--state <file>] [--daemon url]
//          [--send --sender <collaborator id> --assignee <id> --parent t/N]
// The last line printed is JSON: { "line": "<the one line for the batching report>" }.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkBudget, readRateLimit } from './gh-budget.mjs';
import { assertLoopback, DEFAULT_DAEMON, makeAppRun } from './pr-budget-notify.mjs';

export const WORKFLOWS = ['ci.yml', 'container.yml', 'base-image.yml'];
export const STEP_MARK = 'ci-image-sources';
/** The probe prints this name; it is not an entry of image-sources.json (change 5). */
export const EXTRA_IMAGES = ['dockerfile-frontend'];
export const STREAK = 3;
export const BACKFILL_DAYS = 7;
export const KEEP_DAYS = 30;
export const CALLS_PER_DAY = 450;
const CONCURRENCY = 8;

const WARNING_RE = /CI-IMAGE-FALLBACK (\S+) preferred (\S+) failed \((.*?)\); (pulled from|the build will use the next source)/;

/** PURE. One annotation message -> { image, source, reason, kind: 'used' | 'unhealthy' }, or null. `used` = a pull went to another source (change 3). */
export function parseWarning(message) {
  const m = WARNING_RE.exec(String(message));
  return m ? { image: m[1], source: m[2], reason: m[3], kind: m[4] === 'pulled from' ? 'used' : 'unhealthy' } : null;
}

/**
 * PURE. One day's state per image. `jobs`: [{ url, warnings: [parsed] | null }] for every job that ran the step (null = its annotations could not be read).
 * `complete`: every run and job of the day was read and none was still going. Counts JOBS, not lines (change 3).
 */
export function dayStates({ images, jobs, complete }) {
  const names = new Set(images);
  for (const j of jobs) for (const w of j.warnings ?? []) names.add(w.image);
  const read = complete && jobs.every((j) => j.warnings !== null);
  const out = {};
  for (const image of names) {
    const hit = jobs.filter((j) => (j.warnings ?? []).some((w) => w.image === image));
    const warnings = hit.flatMap((j) => j.warnings.filter((w) => w.image === image));
    const count = (kind) => hit.filter((j) => j.warnings.some((w) => w.image === image && w.kind === kind)).length;
    let state = 'clean';
    if (hit.length) state = 'fallback';
    else if (!read) state = 'unknown';
    else if (!jobs.length) state = 'not-used';
    out[image] = hit.length
      ? { state, jobs: jobs.length, used: count('used'), unhealthy: count('unhealthy'), source: warnings[0].source, reason: warnings[0].reason, links: hit.slice(0, 3).map((j) => j.url) }
      : { state, jobs: jobs.length };
  }
  return out;
}

/** PURE. Trailing run of `wanted` for one image, newest day first; a state in `skip` neither counts nor ends it. Returns the days counted. */
export function trailing(days, image, wanted, skip) {
  const found = [];
  for (const day of Object.keys(days).sort().reverse()) {
    const state = days[day].images[image]?.state ?? 'unknown';
    if (state === wanted) found.push(day);
    else if (!skip.includes(state)) break;
  }
  return found;
}

export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** PURE. Days to read, newest first (change 4): the last full UTC day and any of the BACKFILL_DAYS before it not yet stored as complete. */
export function daysToRead(stored, nowMs) {
  const out = [];
  for (let n = 1; n <= BACKFILL_DAYS; n++) {
    const day = utcDay(nowMs - n * 86400000);
    if (!stored[day]?.complete) out.push(day);
  }
  // Before the first run there is no history to fill: read only the streak's worth.
  return Object.keys(stored).length ? out : out.slice(0, STREAK);
}

async function pool(items, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/** IMPURE through `api(path) -> Promise<object>`. Never throws: whatever cannot be read makes the day incomplete, with a WARN. */
export async function readDay({ api, repo, day, warn }) {
  let complete = true;
  const failed = (what, e) => { complete = false; warn(`WARN: ci-image-fallback-report: ${day}: could not read ${what} (${String(e.message).split('\n')[0].slice(0, 160)}); the day cannot be called clean.`); };
  const pages = async (url, key) => {
    const all = [];
    for (let page = 1; page <= 10; page++) {
      const body = await api(`${url}${url.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      all.push(...body[key]);
      if (body[key].length < 100 || all.length >= body.total_count) return all;
    }
    throw new Error('more than 1000 results; the rest were not read');
  };
  const runs = [];
  for (const wf of WORKFLOWS) {
    try { runs.push(...await pages(`repos/${repo}/actions/workflows/${wf}/runs?created=${day}`, 'workflow_runs')); } catch (e) { failed(`the ${wf} runs`, e); }
  }
  const jobs = (await pool(runs, async (run) => {
    if (run.status !== 'completed') complete = false;
    try { return await pages(`repos/${repo}/actions/runs/${run.id}/jobs?filter=all`, 'jobs'); } catch (e) { failed(`the jobs of run ${run.id}`, e); return []; }
  })).flat().filter((j) => (j.steps ?? []).some((s) => s.name.includes(STEP_MARK) && s.conclusion !== 'skipped'));
  const read = await pool(jobs, async (job) => {
    try {
      const notes = await api(`repos/${repo}/check-runs/${job.id}/annotations?per_page=100`);
      return { url: job.html_url, warnings: notes.map((a) => parseWarning(a.message)).filter(Boolean) };
    } catch (e) { failed(`the annotations of job ${job.id}`, e); return { url: job.html_url, warnings: null }; }
  });
  return { jobs: read, complete };
}

/** PURE-ish. readDay, abandoned at `ms` (t/3759): its requests are aborted and it returns null, so the caller can still report and open tickets. */
async function readDayWithin(ms, { api, repo, day, warn }) {
  const stop = new AbortController();
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => { stop.abort(); resolve(null); }, Math.max(0, ms)); });
  const reading = readDay({
    api: async (p) => { stop.signal.throwIfAborted(); return api(p, stop.signal); },
    repo, day, warn: (m) => { if (!stop.signal.aborted) warn(m); }, // an aborted request is not a read failure worth naming one by one
  });
  const read = await Promise.race([reading, late]);
  clearTimeout(timer);
  return stop.signal.aborted ? null : read;
}

export function ticketText(image, days, stored) {
  const rows = [...days].reverse().map((d) => {
    const s = stored[d].images[image];
    return `- ${d}: ${s.used} job(s) pulled from another source, ${s.unhealthy} found the preferred one unhealthy, of ${s.jobs} that ran the step. ${s.source}: ${s.reason}. ${s.links.join(' ')}`;
  });
  // t/3212#3: our own copy is on hold; a repeated fallback of one of these two images is what reopens it.
  const reopen = ['buildkit', 'binfmt'].includes(image) ? ' We are down to one source: reopen t/3212 (our own copy of this image).' : '';
  return `**In plain words:** our builds have had to fetch the \`${image}\` image from a backup source on ${days.length} days running. Done when builds get it from the first source again, or the source order is changed on purpose.\n\n${rows.join('\n')}\n\nSources are listed in \`.github/ci/image-sources.json\` (t/2381).${reopen} Opened by \`ci-image-fallback-report.mjs\` (t/3213).`;
}

/** Opens one ticket per image on a STREAK, unless the one recorded for it is still open. Returns the line's notes; a failure is a WARN note, never silence. */
export async function openTickets({ images, state, appRun, o, warn }) {
  const notes = [];
  for (const image of images) {
    const days = trailing(state.days, image, 'fallback', ['unknown', 'not-used']);
    if (days.length < STREAK) continue;
    try {
      const had = state.tickets[image];
      if (had && !['Done', 'Cancelled'].includes((await appRun('tickets', 'get', { id: had })).status)) { notes.push(`${image}: ${days.length} days running, ${had}`); continue; }
      const made = await appRun('tickets', 'create', { author: o.sender, assignee: o.assignee, parent: o.parent, title: `Stop builds falling back to a backup source for the ${image} image` });
      state.tickets[image] = made.id;
      notes.push(`${image}: ${days.length} days running, opened ${made.id}`);
      await appRun('tickets', 'comment', { id: made.id, author: o.sender, body: ticketText(image, days, state.days) });
    } catch (e) {
      warn(`WARN: ci-image-fallback-report: ticket for ${image} failed (${e.message}).`);
      notes.push(`${image}: ${days.length} days running, TICKET FAILED`);
    }
  }
  return notes;
}

/** PURE. The one line for the batching report. */
export function reportLine({ day, states, known, notes, faults }) {
  const fell = Object.entries(states).filter(([, s]) => s.state === 'fallback').map(([i, s]) => `${i} (${s.used} used, ${s.unhealthy} unhealthy, of ${s.jobs} jobs)`);
  const unread = Object.entries(states).filter(([, s]) => s.state === 'unknown').map(([i]) => i);
  const strange = Object.keys(states).filter((i) => !known.includes(i));
  const parts = [`image fallbacks ${day} (UTC): ${fell.length ? fell.join(', ') : 'none seen'}`];
  if (unread.length) parts.push(`not fully read: ${unread.join(', ')}`);
  parts.push(...notes);
  if (faults.length) parts.push(`WARN: this count has been unreadable ${STREAK} days running for ${faults.join(', ')}`);
  if (strange.length) parts.push(`WARN: unknown image name(s): ${strange.join(', ')}`);
  return parts.join('; ');
}

export async function run(o, deps) {
  const warn = deps.warn ?? console.warn;
  const now = deps.now ?? Date.now();
  const known = [...deps.images, ...EXTRA_IMAGES];
  const state = { days: {}, tickets: {}, ...deps.load() };
  const days = o.day ? [o.day] : daysToRead(state.days, now);
  const clock = deps.clock ?? Date.now;
  const stopAt = clock() + o.seconds * 1000 * 0.9;
  let longest = 0;
  // The day the line reports: the one asked for, else the last full UTC day, which is read first unless it is already stored.
  const latest = o.day ?? utcDay(now - 86400000);
  for (const day of days) {
    // Newest first, saved as each is read: what the time or the rate limit leaves out is read by a later run.
    // t/3667: a day is started only if one as long as the longest so far, and a fifth more, still fits: a killed run opens no ticket.
    const started = clock();
    if (day !== days[0] && started + longest * 1.2 > stopAt) { warn(`WARN: ci-image-fallback-report: out of time; ${day} and earlier are left for the next run.`); break; }
    const budget = await deps.budget();
    if (!budget.ok) { warn(`WARN: ci-image-fallback-report: GitHub budget too low (${budget.reason ?? 'refused'}); ${day} and earlier are left for the next run.`); break; }
    // t/3759: an older day is abandoned when the time is nearly up. The reported day gets all the time there is.
    const args = { api: deps.api, repo: o.repo, day, warn };
    const read = day === latest ? await readDay(args) : await readDayWithin(stopAt - clock(), args);
    if (!read) { warn(`WARN: ci-image-fallback-report: out of time while reading ${day}; nothing is saved for it, and it is left for the next run.`); break; }
    const { jobs, complete } = read;
    const images = dayStates({ images: known, jobs, complete });
    // A fallback once seen stands, even if a later read of the same day cannot see it again (change 2).
    for (const [image, was] of Object.entries(state.days[day]?.images ?? {})) if (was.state === 'fallback' && images[image]?.state !== 'fallback') images[image] = was;
    state.days[day] = { complete: complete && jobs.every((j) => j.warnings !== null), images };
    if (o.send) deps.save(state);
    longest = Math.max(longest, clock() - started);
  }
  if (!state.days[latest]) return { line: `image fallbacks ${latest} (UTC): count missing (not read)`, state };
  const notes = o.send ? await openTickets({ images: known, state, appRun: deps.appRun, o, warn }) : [];
  const faults = known.filter((i) => trailing(state.days, i, 'unknown', ['not-used']).length >= STREAK);
  for (const day of Object.keys(state.days)) if (day < utcDay(now - KEEP_DAYS * 86400000)) delete state.days[day];
  if (o.send) deps.save(state);
  return { line: reportLine({ day: latest, states: state.days[latest].images, known, notes, faults }), state };
}

export function parseArgs(argv) {
  const local = process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local');
  const o = { repo: 'AI-Rosetta-Stone/ai-triad-research', day: null, state: path.join(local, 'aitriad', 'ci-image-fallback-state.json'), daemon: DEFAULT_DAEMON, send: false, seconds: 240 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--send') o.send = true;
    else if (['--repo', '--day', '--state', '--daemon', '--sender', '--assignee', '--parent', '--seconds'].includes(k) && argv[i + 1]) o[k.slice(2)] = argv[++i];
    else throw new Error(`unknown or incomplete argument ${JSON.stringify(k)}`);
  }
  o.seconds = Number(o.seconds);
  if (o.day && !/^\d{4}-\d{2}-\d{2}$/.test(o.day)) throw new Error('--day is YYYY-MM-DD');
  if (o.send && (!o.sender || !o.assignee || !o.parent)) throw new Error('--send needs --sender, --assignee and --parent');
  return o;
}

async function main(argv) {
  const o = parseArgs(argv);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const images = JSON.parse(fs.readFileSync(path.join(root, '.github', 'ci', 'image-sources.json'), 'utf8')).images.map((i) => i.id);
  const gh = promisify(execFile);
  const { line } = await run(o, {
    images,
    api: async (p, signal) => JSON.parse((await gh('gh', ['api', p], { maxBuffer: 64 * 1024 * 1024, timeout: 60000, windowsHide: true, signal })).stdout),
    budget: async () => checkBudget({ need: CALLS_PER_DAY, rateLimitJson: await readRateLimit() }),
    load: () => {
      try { return JSON.parse(fs.readFileSync(o.state, 'utf8')); } catch (e) {
        if (e.code !== 'ENOENT') console.warn(`WARN: ci-image-fallback-report: state file unreadable (${e.message}); starting again, an open ticket may be repeated.`);
        return {};
      }
    },
    save: (s) => { fs.mkdirSync(path.dirname(o.state), { recursive: true }); fs.writeFileSync(`${o.state}.tmp`, JSON.stringify(s)); fs.renameSync(`${o.state}.tmp`, o.state); },
    appRun: o.send ? makeAppRun(assertLoopback(o.daemon)) : null,
  });
  // t/3759: end as soon as the line is out, so that nothing still pending can keep the program alive past the parent's limit.
  process.stdout.write(`${JSON.stringify({ line })}\n`, () => process.exit(0));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`ci-image-fallback-report: ${e.message}`); process.exitCode = 1; });
}
