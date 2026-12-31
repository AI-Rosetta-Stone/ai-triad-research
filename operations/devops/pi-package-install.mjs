// t/3857: installs new packages in the PI's code folder (terms: t/3857#2 and #6, plan #4). Run it from a worktree of current main, never
// from a scratch folder. Without --apply it changes nothing in the code folder and prints what it would do.
//
//   node operations/devops/pi-package-install.mjs --repo <code folder> [--target <full commit id>]
//   ... --apply --target <id> --changes <from the dry run> --sender <id> --lead <id> --decision D-N --notice-sent <time of the Tech Lead's
//       message to the PI, with zone> --quality-idle <their ping> [--go <the Tech Lead's ping or comment, when the dry run says one is needed>]
//   ... --resume-back --recovery <folder of a run that did not finish> --sender <id>
//
// Exit 0 done (or a clean dry run) | 2 stopped, nothing changed | 3 stopped after the code moved, packages untouched | 20 failed and went
// back | 21 a person is needed: read the message and the run's state.json. It never deletes the old packages and never tries a fix.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appOpenVerdict, appRun, FF_ENV, INSTALL_FILE, makeGit, NOTICE_MINUTES, onlyScriptLinesChanged, probeDevApp, realDeps, run as fastForward } from './shared-checkout-ff.mjs';
import { packageChanges, parseYaml } from './pi-package-changes.mjs';
import { deleteLeftovers, smoke, startCheck, testStartParent } from './pi-package-test-start.mjs';
import { defaultRecoveryBase, FINISHED, STATE_FILE as STATE, unfinishedRuns } from './pi-package-state.mjs';
import { withHeavyLock } from './heavy-lock.mjs';

export const TECH_LEAD = 'ad4e628f-977f-474e-ae78-f0600f1b1066';
export const NOTICE_WAIT_MS = 5 * 60 * 1000;
export const NOTICE_OLDEST_MS = 24 * 60 * 60 * 1000;   // an older message no longer warns the PI about this run
const HERE = path.dirname(fileURLToPath(import.meta.url));

const first = (err) => String(err?.stderr || err?.message || err).trim().split('\n')[0];
const slug = (p) => p.replaceAll('/', '__');
const nodeModulesOf = (importer) => (importer === '.' ? 'node_modules' : `${importer}/node_modules`);

// ---------------------------------------------------------------- what is there

/** Every installed file, folder and link under `dirs`, links read and not followed. Long paths are handled. */
export async function inventory(root, dirs) {
  const out = {};
  const long = (p) => path.toNamespacedPath(path.resolve(p));
  const walk = async (rel) => {
    for (const e of await fs.promises.readdir(long(path.join(root, rel)), { withFileTypes: true })) {
      const r = `${rel}/${e.name}`; const p = long(path.join(root, r));
      if (e.isSymbolicLink()) out[r] = `L ${await fs.promises.readlink(p)}`;
      else if (e.isDirectory()) { out[r] = 'D'; await walk(r); }
      else out[r] = `F ${(await fs.promises.lstat(p)).size}`;
    }
  };
  for (const d of dirs) if (fs.existsSync(path.join(root, d))) { out[d] = 'D'; await walk(d); }
  return out;
}

export const differences = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);

/** The package files the move brings, and whether they need a go. */
export function readChanges(git, start, target) {
  const files = String(git(['diff-tree', '-r', '--name-only', '--no-renames', '-z', start, target])).split('\0').filter((p) => INSTALL_FILE.test(p));
  const read = (side, f) => { try { return String(git(['cat-file', 'blob', `${side === 'before' ? start : target}:${f}`])); } catch { return null; } };
  const changes = packageChanges({ files, read, onlyScriptLinesChanged });
  const importers = new Set();
  for (const side of ['before', 'after']) { const text = read(side, 'pnpm-lock.yaml'); if (text) for (const k of Object.keys(parseYaml(text).importers ?? {})) importers.add(k); }
  return { ...changes, dirs: [...importers].map(nodeModulesOf).sort() };
}

/** Worktrees of the code folder that would use its packages: no node_modules of their own, or a link into it. */
export function sharingWorktrees(root, worktrees) {
  const inside = (p) => path.resolve(p).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep);
  return worktrees.filter((wt) => {
    if (path.resolve(wt).toLowerCase() === path.resolve(root).toLowerCase()) return false;
    let st;
    try { st = fs.lstatSync(path.join(wt, 'node_modules')); } catch { return inside(wt); }   // resolution walks up to the folder's packages
    if (st.isSymbolicLink()) { try { return inside(fs.realpathSync(path.join(wt, 'node_modules'))); } catch { return true; } }
    return !['.pnpm', '.modules.yaml'].some((n) => fs.existsSync(path.join(wt, 'node_modules', n)));
  });
}

/** [{ pid, parent, line }] of every process (Windows). Throws when it cannot be read. */
export function listProcesses(execFile = execFileSync) {
  const script = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false; ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ForEach-Object { @{ pid=$_.ProcessId; parent=$_.ParentProcessId; line=[string]$_.CommandLine } })";
  return JSON.parse(String(execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 })));
}

/** The sharing worktrees some other process's command line names. This process and its parents don't count. */
export function busyWorktrees(worktrees, processes, self = process.pid) {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const mine = new Set();
  for (let p = self; p && !mine.has(p); p = byPid.get(p)?.parent) mine.add(p);
  const norm = (s) => `${s.replaceAll('\\', '/').toLowerCase()}`;
  return worktrees.filter((wt) => {
    const base = norm(path.resolve(wt));
    return processes.some((p) => !mine.has(p.pid) && new RegExp(`${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`).test(norm(p.line)));
  });
}

/** Everything that can be read before anything is touched: the facts of this move and every reason to stop. */
export function survey(ctx, { target: asked } = {}) {
  const { root, git, deps } = ctx;
  const stops = [];
  const at = (args) => String(git(args)).trim();
  const attempt = (what, fn) => { try { return fn(); } catch (err) { stops.push(`${what} could not be read: ${first(err)}`); return null; } };
  const open = attempt('whether the app is open', () => deps.appOpen());
  if (open?.appOpen) stops.push(`the app is open (${open.reasons.join('; ')})`);
  attempt('the fetch', () => git(['fetch', '-q', 'origin']));
  const branch = attempt('the branch', () => at(['rev-parse', '--abbrev-ref', 'HEAD']));
  if (branch && branch !== 'main') stops.push(`the folder is on ${branch}, not main`);
  const dirty = attempt('the folder state', () => at(['status', '--porcelain', '--untracked-files=no']));
  if (dirty) stops.push(`the folder has changed files: ${dirty.split('\n').slice(0, 5).join(', ')}`);
  const start = attempt('the starting commit', () => at(['rev-parse', 'HEAD']));
  const target = attempt('the target', () => at(['rev-parse', asked ?? 'origin/main']));
  let changes = null;
  if (start && target) {
    attempt('whether the target is on main', () => { try { git(['merge-base', '--is-ancestor', target, 'origin/main']); git(['merge-base', '--is-ancestor', start, target]); } catch (err) { if (err?.status !== 1) throw err; stops.push('the target is not ahead of the folder on main'); } });
    if (start === target) stops.push('the folder is already at the target');
    else changes = attempt('the package changes', () => readChanges(git, start, target));
    if (changes && !changes.files.length) stops.push('the move changes no package file: use shared-checkout-ff.mjs');
  }
  attempt('the worktrees that share packages', () => {
    const list = at(['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9).trim());
    const busy = busyWorktrees(sharingWorktrees(root, list).filter((w) => path.resolve(w, 'operations', 'devops') !== HERE), deps.processes());
    if (busy.length) stops.push(`in use and sharing the folder's packages: ${busy.join(', ')}`);
  });
  attempt('the recovery folder', () => {
    fs.mkdirSync(ctx.recoveryBase, { recursive: true });
    if (fs.statSync(ctx.recoveryBase).dev !== fs.statSync(root).dev) stops.push('the recovery folder is on another drive, so packages cannot be renamed into it');
    for (const run of unfinishedRuns(root, ctx.recoveryBase)) stops.push(`an earlier run did not finish: --resume-back --recovery ${run}`);
  });
  return { start, target, changes, stops };
}

/** Why an --apply may not start, beyond what the survey found. */
export function applyProblems(opts, found, now) {
  const why = [];
  if (!/^[0-9a-f]{40}$/.test(opts.target ?? '')) why.push('--target <full commit id> is needed');
  if (!opts.sender || !opts.lead) why.push('--sender and --lead are needed');
  if (!/^D-\d+$/.test(opts.decision ?? '')) why.push('--decision D-N is needed: the Tech Lead adds the item and tells the PI');
  const sent = /(Z|[+-]\d\d:?\d\d)$/.test(opts.noticeSent ?? '') ? Date.parse(opts.noticeSent) : NaN;
  if (!Number.isFinite(sent)) why.push('--notice-sent <time with zone> is needed: when the Tech Lead told the PI');
  else if (now - sent < NOTICE_WAIT_MS) why.push(`five minutes have not passed since the notice (${Math.round((now - sent) / 1000)} s)`);
  else if (now - sent > NOTICE_OLDEST_MS) why.push('the notice is more than a day old');
  if (!opts.qualityIdle) why.push('--quality-idle <ping> is needed: Quality confirms their worktrees are idle');
  if (found.changes) {
    if (opts.changes !== found.changes.fingerprint) why.push(`--changes ${opts.changes ?? '(missing)'} is not these package changes (${found.changes.fingerprint}): run the dry run again`);
    if (found.changes.goReasons.length && !opts.go) why.push(`the Tech Lead's go is needed (--go): ${found.changes.goReasons.join('; ')}`);
  }
  return why;
}

// ---------------------------------------------------------------- the packages

const save = (run, state) => { fs.writeFileSync(path.join(run, `${STATE}.tmp`), JSON.stringify(state, null, 2)); fs.renameSync(path.join(run, `${STATE}.tmp`), path.join(run, STATE)); };

/** Renames every pair, or none: a failure puts back what was renamed and throws. */
export function renameAll(pairs, rename = fs.renameSync) {
  const done = [];
  try {
    for (const [from, to] of pairs) { fs.mkdirSync(path.dirname(to), { recursive: true }); rename(from, to); done.push([from, to]); }
  } catch (err) {
    for (const [from, to] of done.reverse()) rename(to, from);
    throw new Error(`a rename failed and the ${done.length} before it were undone: ${err.message}`);
  }
}

/** Puts the set-aside folders back. Safe to run twice: a folder whose old copy is already in place is left alone. */
export function restorePackages(run, state, rename = fs.renameSync) {
  const spare = path.join(run, `new-${Date.now()}`);
  const pairs = [];
  for (const d of state.dirs) {
    const here = path.join(state.root, d); const aside = path.join(run, 'old', slug(d));
    const set = fs.existsSync(aside);
    if (!set && state.existing.includes(d)) continue;   // never renamed, or already back
    if (fs.existsSync(here)) pairs.push([here, path.join(spare, slug(d))]);
    if (set) pairs.push([aside, here]);
  }
  renameAll(pairs, rename);
}

function install(root, run) {
  const out = fs.openSync(path.join(run, 'install.log'), 'w');
  try {
    const r = spawnSync('pnpm install --frozen-lockfile', { cwd: root, shell: true, stdio: ['ignore', out, out], timeout: 30 * 60 * 1000 });
    if (r.status !== 0) throw new Error(`the install failed (${path.join(run, 'install.log')})`);
  } finally { fs.closeSync(out); }
}

/** The installed tree is the lockfile's: pnpm's own record of it, and every direct dependency's version. */
export function checkInstalled(root) {
  const text = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r/g, '');
  if (text('pnpm-lock.yaml') !== text('node_modules/.pnpm/lock.yaml')) throw new Error('what was installed differs from the lockfile');
  for (const [dir, imp] of Object.entries(parseYaml(text('pnpm-lock.yaml')).importers)) {
    for (const [name, dep] of Object.entries({ ...imp?.dependencies, ...imp?.devDependencies })) {
      const want = String(dep.version).replace(/\(.*$/, '');
      if (!/^\d+\.\d+\.\d+/.test(want)) continue;   // a workspace link or an alias
      const file = path.join(root, dir, 'node_modules', name, 'package.json');
      const got = JSON.parse(fs.readFileSync(file, 'utf8')).version;
      if (got !== want) throw new Error(`${dir}: ${name} is ${got}, the lockfile says ${want}`);
    }
  }
}

// ---------------------------------------------------------------- the run

const appIsOpen = (ctx) => { try { return ctx.deps.appOpen(); } catch (err) { return { appOpen: true, reasons: [first(err)] }; } };
const changedFiles = (ctx) => String(ctx.git(['status', '--porcelain', '--untracked-files=no'])).trim();

/** Best effort after the point of no return; the console always has the message. */
async function tell(ctx, body) {
  ctx.log(body);
  try { await ctx.deps.ping(body); } catch (err) { ctx.log(`WARN: the Tech Lead could not be pinged: ${first(err)}`); }
}

/** Returns the folder to the starting commit, then the old packages, then a test start. Only ever called after the code moved. */
export async function goBack(ctx, run, state, reason) {
  const { git, deps } = ctx;
  const person = async (why) => {
    await tell(ctx, `t/3857: going back STOPPED and needs a person: ${why}. It had failed with: ${reason}. Nothing was forced. Run folder: ${run}`);
    return { exit: 21, action: 'needs-person', reasons: [why, reason], run };
  };
  state.phase = 'back'; state.failure = reason; save(run, state);
  const open = appIsOpen(ctx);
  if (open.appOpen) return person(`the app is open (${open.reasons.join('; ')}); close it, then --resume-back`);
  try {
    const head = String(git(['rev-parse', 'HEAD'])).trim();
    if (head !== state.start) {
      const branch = String(git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      if (branch !== 'main' || head !== state.target) return person(`the folder is at ${head.slice(0, 9)} on ${branch}, which this run did not put there`);
      if (changedFiles(ctx)) return person('the folder has changed files');
      const hooks = fs.mkdtempSync(path.join(os.tmpdir(), 'aitriad-nohooks-'));
      try { git(['-c', `core.hooksPath=${hooks}`, 'reset', '-q', '--keep', state.start], FF_ENV); } finally { fs.rmdirSync(hooks); }
    }
    restorePackages(run, state, deps.rename);
    if (state.before) {
      const diff = differences(JSON.parse(fs.readFileSync(path.join(run, state.before), 'utf8')), await inventory(state.root, state.dirs));
      if (diff.length) return person(`the packages differ from before in ${diff.length} places, first ${diff.slice(0, 3).join(', ')}`);
    }
  } catch (err) { return person(first(err)); }
  let started = 'the old version test-started';
  try { await deps.startCheck(path.join(run, 'start-back')); } catch (err) { started = `THE OLD VERSION DID NOT TEST-START: ${first(err)}`; }
  state.phase = 'back-done'; save(run, state);
  await tell(ctx, `t/3857: the install FAILED and was undone. Reason: ${reason}. The folder is back at ${state.start.slice(0, 9)} with its old packages; ${started}. Run folder: ${run}`);
  return { exit: started.startsWith('THE') ? 21 : 20, action: 'went-back', reasons: [reason], run };
}

async function applyUnderLock(ctx, opts) {
  const { git, deps, root } = ctx;
  const found = survey(ctx, opts);
  const why = [...found.stops, ...applyProblems(opts, found, deps.now())];
  if (why.length) return { exit: 2, action: 'stopped', reasons: why };
  const run = path.join(ctx.recoveryBase, deps.stamp());
  fs.mkdirSync(run);
  const state = {
    root, start: found.start, target: found.target, dirs: found.changes.dirs, existing: found.changes.dirs.filter((d) => fs.existsSync(path.join(root, d))), before: null, phase: 'moving',
    decision: opts.decision, go: opts.go ?? null, noticeSent: opts.noticeSent, qualityIdle: opts.qualityIdle,
  };
  save(run, state);
  // A stop with the code already moved stays unfinished, so --resume-back can take it back; otherwise nothing could install it later.
  const stop = async (exit, reason) => {
    state.phase = exit === 3 ? 'moved' : 'stopped'; state.failure = reason; save(run, state);
    const then = exit === 3 ? ` Close the app, then: --resume-back --recovery ${run}` : '';
    await tell(ctx, `t/3857: stopped before any package was touched: ${reason}. The folder is at ${String(git(['rev-parse', 'HEAD'])).trim().slice(0, 9)} (it started at ${state.start.slice(0, 9)}).${then}`);
    return { exit, action: 'stopped', reasons: [reason], run };
  };
  let moved;
  try {
    fs.writeFileSync(path.join(run, 'before.json'), JSON.stringify(await inventory(root, state.dirs)));
    state.before = 'before.json'; save(run, state);
    moved = await deps.move(state.target, run);
  } catch (err) { moved = { action: first(err) }; }
  const head = String(git(['rev-parse', 'HEAD'])).trim();
  if (moved.action !== 'fast-forwarded' || head !== state.target) {
    const reason = `the code did not move to the target (${moved.action}${moved.reasons ? `: ${moved.reasons.join('; ')}` : ''})`;
    return head === state.start ? stop(2, reason) : goBack(ctx, run, state, reason);
  }
  // Term 3: the app open before the rename means stop, and moving files under it is no way to stop.
  const open = appIsOpen(ctx);
  if (open.appOpen) return stop(3, `the app was opened after the code moved (${open.reasons.join('; ')}), so the new code is there with the old packages`);
  try {
    await deps.ping(`t/3857: the code is at ${state.target.slice(0, 9)}; setting the old packages aside now and installing. Run folder: ${run}`);
    state.phase = 'renaming'; save(run, state);
    renameAll(state.existing.map((d) => [path.join(root, d), path.join(run, 'old', slug(d))]), deps.rename);
    state.phase = 'installing'; save(run, state);
    await deps.install(run);
    state.phase = 'checking'; save(run, state);
    await deps.checkInstalled();
    await deps.smoke();
    const changed = changedFiles(ctx);
    if (changed) throw new Error(`the install changed tracked files: ${changed.split('\n').slice(0, 5).join(', ')}`);
    // Opened after the rename: finishing is the fast way out (going back needs the app closed), and a test start can't run beside it.
    const busy = appIsOpen(ctx);
    if (!busy.appOpen) await deps.startCheck(path.join(run, 'start'));
    state.phase = 'kept'; state.testStarted = !busy.appOpen; save(run, state);
    const said = busy.appOpen ? `THE APP WAS OPENED DURING THE INSTALL (${busy.reasons.join('; ')}), so it was not test-started; tell the PI to restart it` : 'test start passed';
    await tell(ctx, `t/3857: installed at ${state.target.slice(0, 9)}; ${said}. The old packages are in ${path.join(run, 'old')} and stay until the PI has used the app for a day.`);
    return { exit: 0, action: busy.appOpen ? 'installed-not-test-started' : 'installed', run };
  } catch (err) {
    return goBack(ctx, run, state, first(err));
  }
}

/** Deletes data copies left by killed runs; one that can't be deleted ends the run with an error (it holds unpublished work). */
function clearLeftovers(ctx) {
  const left = ctx.deps.leftovers();
  for (const k of left.kept) ctx.log(`left alone in the test-start folder: ${k.name} (${k.why})`);
  for (const name of left.deleted) ctx.log(`WARN: deleted a data copy left by a killed run: ${name}`);
  if (left.failed.length) throw new Error(`data copies holding unpublished work could not be deleted: ${left.failed.map((f) => `${f.name} (${f.why})`).join(', ')}`);
}

/** `opts`: the command line. `ctx`: { root, git, log, recoveryBase, deps: { appOpen, processes, move, install, checkInstalled, smoke, startCheck, ping, rename, leftovers, lock, now, stamp } }. */
export async function main(opts, ctx) {
  // Moving or going back would change the tool's own files under it.
  if (path.resolve(ctx.here ?? HERE) === path.resolve(ctx.root, 'operations', 'devops')) return { exit: 2, action: 'stopped', reasons: ['this is the code folder\'s own copy of the tool: run it from a worktree of current main'] };
  if (opts.resumeBack) {
    const run = path.resolve(opts.recovery ?? '');
    const state = JSON.parse(fs.readFileSync(path.join(run, STATE), 'utf8'));
    if (FINISHED.includes(state.phase)) return { exit: 2, action: 'stopped', reasons: [`that run is finished (${state.phase})`] };
    if (path.resolve(state.root) !== path.resolve(ctx.root)) return { exit: 2, action: 'stopped', reasons: [`that run was for ${state.root}`] };
    const out = await ctx.deps.lock(() => goBack(ctx, run, state, state.failure ?? 'the run was interrupted'));
    // Going back first: a leftover copy that can't be deleted must not leave the folder half-installed. It still ends in an error.
    try { clearLeftovers(ctx); } catch (err) {
      await tell(ctx, `t/3857: ${err.message}`);
      return { ...out, exit: 21, reasons: [...out.reasons, err.message] };
    }
    return out;
  }
  clearLeftovers(ctx);
  if (!opts.apply) {
    const found = survey(ctx, opts);
    const c = found.changes;
    ctx.log(`from ${found.start} to ${found.target}`);
    if (c) {
      ctx.log(`package files: ${c.files.join(', ') || 'none'}\nadded: ${c.added.join(', ') || 'none'}\nremoved: ${c.removed.join(', ') || 'none'}`);
      ctx.log(c.goReasons.length ? `THE TECH LEAD'S GO IS NEEDED:\n  ${c.goReasons.join('\n  ')}` : 'no go needed: patch and minor updates of build-only packages');
      ctx.log(`--changes ${c.fingerprint}`);
    }
    ctx.log(found.stops.length ? `WOULD STOP:\n  ${found.stops.join('\n  ')}` : 'nothing would stop it now');
    return { exit: found.stops.length ? 2 : 0, action: 'dry-run', reasons: found.stops, found };
  }
  const early = applyProblems(opts, { changes: null }, ctx.deps.now());
  if (early.length) return { exit: 2, action: 'stopped', reasons: early };
  return ctx.deps.lock(() => applyUnderLock(ctx, opts));
}

export function parseArgs(argv) {
  const flags = { '--apply': 'apply', '--resume-back': 'resumeBack' };
  const values = { '--repo': 'repo', '--target': 'target', '--changes': 'changes', '--sender': 'sender', '--lead': 'lead', '--tech-lead': 'techLead', '--decision': 'decision', '--notice-sent': 'noticeSent', '--quality-idle': 'qualityIdle', '--go': 'go', '--recovery': 'recovery', '--data': 'data' };
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (flags[argv[i]]) o[flags[argv[i]]] = true;
    else if (values[argv[i]] && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) { o[values[argv[i]]] = argv[i + 1]; i += 1; } else throw new Error(`unknown or incomplete option: ${argv[i]}`);
  }
  if (!o.repo) throw new Error('--repo <code folder> is needed');
  return o;
}

function realContext(opts) {
  const root = path.resolve(opts.repo);
  const git = makeGit(root);
  const dataRoot = opts.data ?? process.env.AI_TRIAD_DATA_ROOT ?? path.resolve(root, JSON.parse(fs.readFileSync(path.join(root, '.aitriad.json'), 'utf8')).data_root);
  return {
    root, git, log: (m) => console.log(m), recoveryBase: defaultRecoveryBase(),
    deps: {
      appOpen: () => appOpenVerdict(probeDevApp(root)),
      processes: () => listProcesses(),
      move: (pin, run) => fastForward({ root, sender: opts.sender, lead: opts.lead, noticeMinutes: NOTICE_MINUTES, pin, ownRun: run, deps: realDeps(root) }),
      install: (run) => install(root, run),
      checkInstalled: () => checkInstalled(root),
      smoke: () => smoke(root),
      startCheck: (outDir) => startCheck({ root, dataRoot, outDir }),
      ping: (body) => appRun('chat', 'send', { sender: opts.sender, to: opts.techLead ?? TECH_LEAD, body }),
      rename: fs.renameSync,
      leftovers: () => deleteLeftovers(testStartParent()),
      lock: (fn) => withHeavyLock(fn, { agent: opts.sender ?? 'unknown', command: 'pi-package-install' }),
      now: () => Date.now(),
      stamp: () => new Date().toISOString().replace(/[:.]/g, '-'),
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const out = await main(opts, realContext(opts));
    const { found, ...brief } = out;
    console.log(JSON.stringify(brief));
    process.exit(out.exit);
  } catch (err) {
    console.error(`pi-package-install: ${err.stack ?? err}`);
    process.exit(21);
  }
}
