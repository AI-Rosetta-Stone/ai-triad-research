// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1896 (TL p/9#1582, t/1576 convention rule; Lead p/233#1021): ONE HEAVY RUN AT A TIME, machine-wide. Mutation runs, full test suites and
// refactor verifies each load a core or more; seven at once (t/1495#34, up to 7 worktrees, CPU 100%) starved the scheduled doctor and drift ticks.
// This tool is the lock they take first.
//
//   node operations/devops/heavy-lock.mjs acquire [--agent <id>] [--command <text>] [--pid <holder pid>] [--wait-ms N]   prints JSON {ok,token,...}
//   node operations/devops/heavy-lock.mjs release --token <t> | --pid <holder pid>  [--force]                            only the owner (token or pid) releases
//   node operations/devops/heavy-lock.mjs status                                                                          JSON {held,owner,stale,ageSec}
//   node operations/devops/heavy-lock.mjs run [--agent <id>] [--command <text>] [--wait-ms N] -- <command> [args...]                        acquire, run, ALWAYS release, exit with the command's code
//   library: withHeavyLock(fn, opts) (re-entrant: a child that inherits HEAVY_LOCK_TOKEN while that lock is still held passes straight through).
//
// THE LOCK is the directory C:/tmp/c/locks/heavy-run (HEAVY_LOCK_DIR overrides it for tests), taken with a plain mkdir (atomic: exactly one process
// creates it). Its only content is owner.txt: JSON {token, pid, startTime, agent, command, utc}. A waiter whose mkdir fails reads the owner:
//   - the owner's pid is gone                                         -> STALE
//   - the pid is alive but its start time differs from the recorded   -> STALE (the pid was reused by another process)
//   - the pid is alive and its start time matches (or cannot be read) -> BUSY: wait, never cleared (a start time that cannot be read never makes a lock stale)
//   - no owner.txt yet                                                -> BUSY for a 10 s grace (the taker is between mkdir and its write), then STALE ('ownerless')
// A stale lock is cleared by RENAMING the directory to heavy-run.stale-<time>-<pid> (atomic: of several waiters one wins), checking that what was renamed is
// still the stale owner read a moment ago (else it is put back and treated as BUSY), and deleting only owner.txt and then the empty directory: nothing is
// ever deleted recursively, and a directory with any other content is left in place and reported (a person decides).
// Waiters poll with exponential backoff and jitter; the wait is BOUNDED (default 20 min; HEAVY_LOCK_WAIT_MS or --wait-ms) and ends loudly, naming the owner (exit 3).
// t/3499 (TL t/2876#28): `run` also waits for FREE MEMORY before it starts the command (the PC at 0.5 GB free made a scheduled pwsh take 3 minutes to start).
// Below HEAVY_LOCK_MIN_FREE_GB (default 4) it WARNs and waits, holding the lock; after HEAVY_LOCK_MEM_WAIT_MS (default 5 min) it WARNs and starts anyway, so
// nobody is stuck. 0 turns it off. It applies to the machine-wide lock; a private HEAVY_LOCK_DIR (tests) gets it only when HEAVY_LOCK_MIN_FREE_GB is set.
// NEVER taken by the scheduled wrappers (the PR doctor, drift, sweep and the rest): they must run on a loaded machine, that is their purpose (a pin test).

import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_LOCK_DIR = 'C:/tmp/c/locks/heavy-run';
export const OWNERLESS_GRACE_MS = 10000;
export const DEFAULT_WAIT_MS = 20 * 60 * 1000;
export const BACKOFF = { baseMs: 1000, maxMs: 15000 };
export const DEFAULT_MIN_FREE_GB = 4;
export const DEFAULT_MEM_WAIT_MS = 5 * 60 * 1000; // t/3510: the holder waits while others queue, so keep this well below DEFAULT_WAIT_MS
export const MEM_POLL_MS = 15000;
const TOKEN_ENV = 'HEAVY_LOCK_TOKEN';

/** PURE. The wait before poll number `n` (0-based): baseMs * 2^n capped at maxMs, then +-25% jitter (random() in [0,1)); never below 1 ms. */
export function backoffMs(n, { baseMs = BACKOFF.baseMs, maxMs = BACKOFF.maxMs, random = Math.random } = {}) {
  const raw = Math.min(maxMs, baseMs * 2 ** Math.min(n, 30));
  return Math.max(1, Math.round(raw * (0.75 + random() * 0.5)));
}

/** Impure. { alive, startTime } of a pid; startTime is a string, equal for the same process every time, or null when it cannot be read. */
export function defaultProcInfo(pid, { platform = process.platform, kill = process.kill.bind(process), run = cp.execFileSync, readFile = fs.readFileSync } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return { alive: false, startTime: null };
  try { kill(pid, 0); } catch (e) { if (e && e.code === 'ESRCH') return { alive: false, startTime: null }; /* EPERM: it exists */ }
  try {
    if (platform === 'win32') {
      const out = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', timeout: 20000, windowsHide: true });
      const t = String(out).trim();
      return t ? { alive: true, startTime: t } : { alive: true, startTime: null };
    }
    const stat = String(readFile(`/proc/${pid}/stat`, 'utf8'));
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');   // after "pid (comm) ": state is field 3, starttime field 22
    return { alive: true, startTime: fields[19] ?? null };
  } catch {
    return { alive: true, startTime: null };   // alive (the kill probe said so) but unreadable: never proof of staleness
  }
}

const fmtOwner = (o) => (o ? `${o.agent ?? 'unknown agent'} (pid ${o.pid}${o.startTime ? `, started ${o.startTime}` : ''}), running "${String(o.command ?? '').slice(0, 120)}", since ${o.utc ?? 'an unknown time'}` : 'an unreadable owner');

/** Reads owner.txt: { owner } | { missing: true } | { unreadable: msg }. */
export function readOwner(dir, fsx = fs) {
  let text;
  try { text = fsx.readFileSync(path.join(dir, 'owner.txt'), 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? { missing: true } : { unreadable: String(e && e.message) }; }
  const raw = text.replace(/\s+/g, ' ').trim().slice(0, 120);   // a hand-written owner.txt (the by-hand convention before this tool): shown, never parsed, never cleared
  try {
    const o = JSON.parse(text);
    if (!o || typeof o !== 'object' || !Number.isInteger(o.pid) || typeof o.token !== 'string') return { unreadable: 'owner.txt has no integer pid and string token', raw };
    return { owner: o };
  } catch (e) { return { unreadable: `owner.txt is not JSON (${e.message})`, raw }; }
}

/** PURE-ish. Is the lock at `dir` stale? { stale: bool, why, owner } -- never stale when it cannot be proven. */
export function classify(dir, { procInfo = defaultProcInfo, now = Date.now, fsx = fs } = {}) {
  let st;
  try { st = fsx.statSync(dir); } catch (e) { return e && e.code === 'ENOENT' ? { held: false } : { held: true, stale: false, why: `cannot stat the lock directory (${e.message})` }; }
  const r = readOwner(dir, fsx);
  if (r.missing) {
    const age = now() - st.mtimeMs;
    return age > OWNERLESS_GRACE_MS ? { held: true, stale: true, why: `ownerless: no owner.txt ${Math.round(age / 1000)} s after the directory was made`, owner: null } : { held: true, stale: false, why: 'the taker has not written owner.txt yet', owner: null };
  }
  if (r.unreadable) return { held: true, stale: false, why: `owner.txt is not this tool's format (${r.unreadable}); never cleared automatically, whoever wrote it removes the directory when done`, owner: null, raw: r.raw ?? '', ageSec: Math.round((now() - st.mtimeMs) / 1000) };
  const o = r.owner;
  const pi = procInfo(o.pid);
  const ageSec = Math.round((now() - st.mtimeMs) / 1000);
  if (!pi.alive) return { held: true, stale: true, why: `its owner pid ${o.pid} is gone`, owner: o, ageSec };
  if (o.startTime && pi.startTime && o.startTime !== pi.startTime) return { held: true, stale: true, why: `pid ${o.pid} is alive but started ${pi.startTime}, not ${o.startTime}: the pid was reused`, owner: o, ageSec };
  return { held: true, stale: false, why: 'the owner is alive', owner: o, ageSec };
}

/**
 * Clears a lock proven stale by `expect` (the classify result). Renames first (atomic), verifies the renamed directory still holds the SAME owner, then removes
 * owner.txt and the empty directory. Returns { cleared: true } | { cleared: false, why }. Never recursive.
 */
export function clearStale(dir, expect, { fsx = fs, now = Date.now, pid = process.pid } = {}) {
  // Windows-first: the put-back rename below FAILS if a new taker already made the directory again (safe). On POSIX rename() would replace an EMPTY directory at that path, so there the put-back can
  // replace a new taker's still-empty directory; the default lock directory is dedicated to this tool and HEAVY_LOCK_DIR is trusted input (an ownerless directory older than 10 s is moved
  // ASIDE, never deleted while it holds anything but owner.txt).
  const aside = `${dir}.stale-${now()}-${pid}`;
  try { fsx.renameSync(dir, aside); } catch (e) { return { cleared: false, why: e && e.code === 'ENOENT' ? 'someone else cleared it first' : `rename failed (${e.message})` }; }
  const r = readOwner(aside, fsx);
  // Security p/275#121: an OWNERLESS verdict (no owner.txt 10 s after the mkdir) is confirmed only by STILL having no owner.txt. A hand-written (unreadable) or valid owner.txt that appeared after the
  // verdict means a person or a live taker got there first: put the directory back, never delete their file. A stale verdict with an owner needs the SAME token.
  const same = expect.owner ? Boolean(r.owner && r.owner.token === expect.owner.token) : Boolean(r.missing);
  if (!same) {
    // we renamed a lock that is not the stale one we read (a new owner took it in between): put it back, and say busy
    try { fsx.renameSync(aside, dir); } catch { /* it exists again: the live owner keeps the new directory; the aside copy is left for a person */ }
    return { cleared: false, why: 'the directory changed owner while it was being cleared; left alone' };
  }
  try {
    const left = fsx.readdirSync(aside).filter((n) => n !== 'owner.txt');
    if (left.length) return { cleared: false, why: `the stale lock directory ${aside} holds other files (${left.slice(0, 3).join(', ')}); not deleted, a person decides` };
    if (r.owner || r.unreadable) fsx.unlinkSync(path.join(aside, 'owner.txt'));
    fsx.rmdirSync(aside);
  } catch (e) { return { cleared: false, why: `could not remove ${aside} (${e.message})` }; }
  return { cleared: true };
}

export class HeavyLockError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'HeavyLockError'; this.code = code; Object.assign(this, extra); }
}

/**
 * Takes the lock, waiting with backoff up to waitMs. Returns { token, owner }. Throws HeavyLockError('busy', ...) naming the owner when the wait ends.
 * deps (all injectable): sleep(ms), now(), random(), procInfo(pid), fsx, log.
 */
export async function acquire({ dir = process.env.HEAVY_LOCK_DIR || DEFAULT_LOCK_DIR, agent = process.env.HEAVY_LOCK_AGENT || 'unknown', command = '', pid = process.pid, waitMs = Number(process.env.HEAVY_LOCK_WAIT_MS) > 0 ? Number(process.env.HEAVY_LOCK_WAIT_MS) : DEFAULT_WAIT_MS } = {}, deps = {}) {
  const fsx = deps.fsx ?? fs; const now = deps.now ?? Date.now; const random = deps.random ?? Math.random; const log = deps.log ?? (() => {});
  const procInfo = deps.procInfo ?? defaultProcInfo;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const t0 = now();
  let n = 0; let lastOwner = null; let lastWhy = ''; let lastRaw = null;
  fsx.mkdirSync(path.dirname(dir), { recursive: true });
  for (;;) {
    try {
      fsx.mkdirSync(dir);   // NOT recursive: EEXIST is the answer 'someone holds it'
      const token = crypto.randomBytes(16).toString('hex');
      const owner = { token, pid, startTime: procInfo(pid).startTime, agent, command: String(command), utc: new Date(now()).toISOString() };
      try { fsx.writeFileSync(path.join(dir, 'owner.txt'), JSON.stringify(owner)); } catch (e) { try { fsx.rmdirSync(dir); } catch { /* */ } throw new HeavyLockError('write_failed', `took the lock directory but could not write owner.txt (${e.message}); released it again`); }
      log(`heavy-lock: acquired by ${fmtOwner(owner)}${n ? ` after ${Math.round((now() - t0) / 1000)} s` : ''}`);
      return { token, owner };
    } catch (e) {
      if (e instanceof HeavyLockError) throw e;
      if (!e || e.code !== 'EEXIST') throw new HeavyLockError('mkdir_failed', `cannot take ${dir} (${e && e.message})`);
    }
    const c = classify(dir, { procInfo, now, fsx });
    if (!c.held) continue;   // it vanished between the mkdir and the read: take it now
    lastOwner = c.owner; lastWhy = c.why; lastRaw = c.raw ?? null;
    if (c.stale) {
      const r = clearStale(dir, c, { fsx, now });
      log(r.cleared ? `heavy-lock: cleared a stale lock (${c.why}); was held by ${fmtOwner(c.owner)}` : `heavy-lock: stale lock not cleared: ${r.why}`);
      if (r.cleared) continue;
      lastWhy = `${c.why}; not cleared: ${r.why}`;
    }
    const waited = now() - t0;
    if (waited >= waitMs) throw new HeavyLockError('busy', `the heavy-run lock is held by ${lastOwner ? fmtOwner(lastOwner) : lastRaw ? `a hand-written owner.txt: "${lastRaw}"` : 'an unreadable owner'} (${lastWhy}); waited ${Math.round(waited / 1000)} s of ${Math.round(waitMs / 1000)} s. Wait for it, or ask the owner; \`heavy-lock.mjs status\` shows it.`, { owner: lastOwner });
    await sleep(Math.min(backoffMs(n++, { random }), Math.max(1, waitMs - waited)));
  }
}

/** Releases. Only the owner (token, or the recorded pid) may; `force` clears a lock only when it is provably stale. Returns { released: true } or throws HeavyLockError('not_owner'). */
export function release({ dir = process.env.HEAVY_LOCK_DIR || DEFAULT_LOCK_DIR, token = null, pid = null, force = false } = {}, deps = {}) {
  const fsx = deps.fsx ?? fs; const procInfo = deps.procInfo ?? defaultProcInfo; const now = deps.now ?? Date.now;
  const c = classify(dir, { procInfo, now, fsx });
  if (!c.held) return { released: false, note: 'no lock was held' };
  if (c.owner && ((token && c.owner.token === token) || (pid !== null && c.owner.pid === pid))) {
    const aside = `${dir}.released-${now()}-${process.pid}`;
    fsx.renameSync(dir, aside);   // atomic, so a racing waiter never sees a half-deleted lock
    const left = fsx.readdirSync(aside).filter((n) => n !== 'owner.txt');
    fsx.unlinkSync(path.join(aside, 'owner.txt'));
    if (left.length) throw new HeavyLockError('not_empty', `released, but ${aside} holds other files (${left.slice(0, 3).join(', ')}); not deleted`);
    fsx.rmdirSync(aside);
    return { released: true };
  }
  if (force && c.stale) {
    const r = clearStale(dir, c, { fsx, now });
    if (r.cleared) return { released: true, forced: 'stale' };
    throw new HeavyLockError('not_owner', `the lock is stale (${c.why}) but could not be cleared: ${r.why}`);
  }
  throw new HeavyLockError('not_owner', `the lock is held by ${fmtOwner(c.owner)}; you are not the owner (pass its --token or the holder's --pid). ${c.stale ? `It is stale (${c.why}): use --force.` : 'It is not stale, so --force would not clear it.'}`, { owner: c.owner });
}

export function status({ dir = process.env.HEAVY_LOCK_DIR || DEFAULT_LOCK_DIR } = {}, deps = {}) {
  const c = classify(dir, { procInfo: deps.procInfo ?? defaultProcInfo, now: deps.now ?? Date.now, fsx: deps.fsx ?? fs });
  return c.held ? { held: true, stale: c.stale, why: c.why, owner: c.owner ? { agent: c.owner.agent, pid: c.owner.pid, startTime: c.owner.startTime, command: c.owner.command, utc: c.owner.utc } : null, raw: c.raw ?? null, ageSec: c.ageSec ?? null } : { held: false };
}

/** Runs fn while holding the lock; ALWAYS releases (also on a throw). Re-entrant through HEAVY_LOCK_TOKEN: a child of a holder passes straight through. */
export async function withHeavyLock(fn, opts = {}, deps = {}) {
  const dir = opts.dir ?? (process.env.HEAVY_LOCK_DIR || DEFAULT_LOCK_DIR);
  const env = deps.env ?? process.env;
  const inherited = env[TOKEN_ENV];
  if (inherited) {
    const r = readOwner(dir, deps.fsx ?? fs);
    if (r.owner && r.owner.token === inherited) return fn();   // our parent holds it and is still running us
  }
  const { token } = await acquire({ ...opts, dir }, deps);
  const prev = env[TOKEN_ENV];
  env[TOKEN_ENV] = token;
  try { return await fn(); } finally {
    if (prev === undefined) delete env[TOKEN_ENV]; else env[TOKEN_ENV] = prev;
    try { release({ dir, token }, deps); } catch (e) { (deps.log ?? console.error)(`heavy-lock: WARN could not release the lock (${e.message})`); }
  }
}

/** PURE. The floor and the wait limit for this environment. An unreadable setting is replaced by the default and named in `warnings`. */
export function memorySettings(env = process.env) {
  const warnings = [];
  const num = (name, dflt) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return dflt;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
    warnings.push(`heavy-lock: WARN ${name}="${raw}" is not a number of 0 or more; using ${dflt}`);
    return dflt;
  };
  const off = env.HEAVY_LOCK_DIR && (env.HEAVY_LOCK_MIN_FREE_GB === undefined || env.HEAVY_LOCK_MIN_FREE_GB === '');
  const minGb = off ? 0 : num('HEAVY_LOCK_MIN_FREE_GB', DEFAULT_MIN_FREE_GB);
  return { minBytes: minGb * 2 ** 30, waitMs: num('HEAVY_LOCK_MEM_WAIT_MS', DEFAULT_MEM_WAIT_MS), warnings };
}
/** Waits until at least minBytes of memory are free, or waitMs has passed. Never refuses: it returns { waitedMs, gaveUp } and the caller starts the command. */
export async function waitForMemory({ minBytes, waitMs }, deps = {}) {
  const freeBytes = deps.freeBytes ?? (() => os.freemem()); const now = deps.now ?? Date.now; const log = deps.log ?? (() => {});
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const gb = (b) => (b / 2 ** 30).toFixed(1);
  const t0 = now(); let said = false;
  for (;;) {
    if (!minBytes) return { waitedMs: 0, gaveUp: false };
    let free;
    try { free = freeBytes(); } catch (e) { log(`heavy-lock: WARN free memory cannot be read (${e.message}); starting without the check`); return { waitedMs: now() - t0, gaveUp: false }; }
    const waited = now() - t0;
    if (free >= minBytes) {
      if (said) log(`heavy-lock: ${gb(free)} GB free after ${Math.round(waited / 1000)} s; starting`);
      return { waitedMs: waited, gaveUp: false };
    }
    if (waited >= waitMs) { log(`heavy-lock: WARN only ${gb(free)} GB of memory free (floor ${gb(minBytes)} GB) after ${Math.round(waited / 1000)} s; starting anyway`); return { waitedMs: waited, gaveUp: true }; }
    if (!said) { log(`heavy-lock: WARN only ${gb(free)} GB of memory free (floor ${gb(minBytes)} GB); waiting up to ${Math.round(waitMs / 1000)} s before starting`); said = true; }
    await sleep(Math.min(MEM_POLL_MS, Math.max(1, waitMs - waited)));
  }
}

// ---------------------------------------------------------------- CLI
/** t/2030: the text a holder puts in owner.txt for waiters to read ("which PR is this run for"). One line, no control characters, not empty, clipped to COMMAND_TEXT_MAX; anything else is a usage error. */
export const COMMAND_TEXT_MAX = 200;
export function cleanCommandText(v) {
  if (typeof v !== 'string') throw new HeavyLockError('usage', '--command needs a text');
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) throw new HeavyLockError('usage', '--command must be one line with no control characters');
  const t = v.trim();
  if (!t) throw new HeavyLockError('usage', '--command must not be empty');
  return t.length > COMMAND_TEXT_MAX ? `${t.slice(0, COMMAND_TEXT_MAX - 3)}...` : t;
}
/** t/2119: the owner text WITHOUT --command is the wrapped command's joined arguments. They are not refused (a legitimate `node -e "<multi-line script>"` has newlines); they get the same one-line, not-empty, COMMAND_TEXT_MAX treatment: control characters become a space, runs of whitespace fold, the text is clipped. */
export function defaultCommandText(rest) {
  const t = rest.join(' ').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (!t) return 'wrapped command';
  return t.length > COMMAND_TEXT_MAX ? `${t.slice(0, COMMAND_TEXT_MAX - 3)}...` : t;
}

export function parseCli(argv) {
  const o = { cmd: argv[0] ?? '', agent: undefined, command: undefined, pid: undefined, token: undefined, waitMs: undefined, force: false, rest: [] };
  const num = (s, name) => { const n = Number(s); if (!Number.isInteger(n) || n <= 0) throw new HeavyLockError('usage', `${name} needs a positive whole number, got "${s}"`); return n; };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o.rest = argv.slice(i + 1); break; }
    else if (a === '--agent') o.agent = argv[++i];
    else if (a === '--command') o.command = cleanCommandText(argv[++i]);
    else if (a === '--pid') o.pid = num(argv[++i], '--pid');
    else if (a === '--token') o.token = argv[++i];
    else if (a === '--wait-ms') o.waitMs = num(argv[++i], '--wait-ms');
    else if (a === '--force') o.force = true;
    else throw new HeavyLockError('usage', `unknown argument ${a}`);
  }
  if (!['acquire', 'release', 'status', 'run'].includes(o.cmd)) throw new HeavyLockError('usage', 'usage: heavy-lock.mjs acquire|release|status|run -- <command>');
  if (o.cmd === 'run' && !o.rest.length) throw new HeavyLockError('usage', 'run needs a command after --');
  if (o.cmd === 'release' && !o.token && o.pid === undefined && !o.force) throw new HeavyLockError('usage', 'release needs --token or --pid (or --force for a stale lock)');
  return o;
}

/** t/3444: npm, npx and pnpm are .cmd shims on Windows, which spawn cannot start without a shell (and a shell would reopen the t/2119 quoting risk). */
const SHIMS = { npm: ['npm/bin/npm-cli.js'], npx: ['npm/bin/npx-cli.js'], pnpm: ['pnpm/bin/pnpm.mjs', 'pnpm/bin/pnpm.cjs'] };
/**
 * What to spawn for `exe`: itself, or (Windows, a bare npm/npx/pnpm) this node with the shim's JavaScript entry point, found beside the first <name>.cmd on PATH (the one a shell
 * would run). Null when that entry point cannot be found: the caller refuses.
 */
export function resolveCommand(exe, args, { platform = process.platform, env = process.env, execPath = process.execPath, exists = fs.existsSync } = {}) {
  const m = platform === 'win32' && /^(npm|npx|pnpm)(\.cmd)?$/i.exec(exe);
  if (!m) return { exe, args };
  const name = m[1].toLowerCase();
  const dirs = String(env.PATH ?? env.Path ?? '').split(';').map((d) => d.replace(/"/g, '')).filter(Boolean);
  const dir = dirs.find((d) => exists(path.win32.join(d, `${name}.cmd`)));
  const js = dir && SHIMS[name].map((f) => path.win32.join(dir, 'node_modules', f)).find((f) => exists(f));
  return js ? { exe: execPath, args: [js, ...args] } : null;
}

export async function cli(argv, { out = console.log, err = console.error, deps = {} } = {}) {
  let o;
  try { o = parseCli(argv); } catch (e) { err(`heavy-lock: ${e.message}`); return 2; }
  const dir = process.env.HEAVY_LOCK_DIR || DEFAULT_LOCK_DIR;
  try {
    if (o.cmd === 'status') { out(JSON.stringify(status({ dir }, deps))); return 0; }
    if (o.cmd === 'acquire') {
      const r = await acquire({ dir, agent: o.agent, command: o.command ?? '', pid: o.pid ?? process.ppid, waitMs: o.waitMs }, { ...deps, log: (m) => err(m) });
      out(JSON.stringify({ ok: true, token: r.token, owner: r.owner }));
      return 0;
    }
    if (o.cmd === 'release') { out(JSON.stringify({ ok: true, ...release({ dir, token: o.token ?? null, pid: o.pid ?? null, force: o.force }, deps) })); return 0; }
    // run
    const [exe, ...args] = o.rest;
    const run = (deps.resolveCommand ?? resolveCommand)(exe, args);
    if (!run) { err(`heavy-lock: NOTHING RAN: cannot start "${exe}" on Windows without a shell, and its JavaScript entry point was not found. Run it as: -- node <path to the tool's .js> ...`); return 2; }
    const env = deps.env ?? process.env;
    // A `run` inside a `run` does not check again: the outer command's own memory would count against the inner one.
    const nested = !!env[TOKEN_ENV] && readOwner(dir, deps.fsx ?? fs).owner?.token === env[TOKEN_ENV];
    const startCommand = () => new Promise((resolve) => {
      const child = cp.spawn(run.exe, run.args, { stdio: 'inherit', shell: false, env: process.env });
      const fwd = (sig) => () => { try { child.kill(sig); } catch { /* */ } };
      process.on('SIGINT', fwd('SIGINT')); process.on('SIGTERM', fwd('SIGTERM'));
      child.on('error', (e) => { err(`heavy-lock: could not start ${exe} (${e.message})`); resolve(127); });
      child.on('exit', (c, sig) => resolve(c ?? (sig ? 128 : 1)));
    });
    const code = await withHeavyLock(async () => {
      if (!nested) {
        const m = memorySettings(env);
        for (const w of m.warnings) err(w);
        await waitForMemory(m, { ...deps, log: (msg) => err(msg) });
      }
      return startCommand();
    }, { dir, agent: o.agent, command: o.command ?? defaultCommandText(o.rest), waitMs: o.waitMs }, { ...deps, log: (m) => err(m) });
    return code;
  } catch (e) {
    if (e instanceof HeavyLockError) { err(`heavy-lock: ${e.message}`); return e.code === 'busy' ? 3 : e.code === 'not_owner' ? 4 : 2; }
    err(`heavy-lock: ERROR ${e.stack ?? e}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  cli(process.argv.slice(2)).then((c) => process.exit(c));
}
