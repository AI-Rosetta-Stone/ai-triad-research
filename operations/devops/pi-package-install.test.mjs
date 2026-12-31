// t/3857: the package install tool, on a small made-up repository. Never the PI's folder, never a real package manager or app.
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lockChanges, manifestReasons, packageChanges, parseYaml } from './pi-package-changes.mjs';
import { applyProblems, busyWorktrees, checkInstalled, inventory, main, parseArgs, renameAll, restorePackages, sharingWorktrees } from './pi-package-install.mjs';
import { copyData, deleteLeftovers, MARKER, newRunId, parentProblem, RUN_ID, withDataCopy } from './pi-package-test-start.mjs';
import { makeGit, onlyScriptLinesChanged, realDeps, realFsx, run as fastForward } from './shared-checkout-ff.mjs';
import { unfinishedRuns } from './pi-package-state.mjs';
import startScenario from './pi-package-start-scenario.mjs';

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 't3857-'));
after(() => fs.rmSync(BASE, { recursive: true, force: true }));
fs.writeFileSync(path.join(BASE, 'gitconfig'), '[user]\n\tname = t\n\temail = t@example.invalid\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = path.join(BASE, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
const fresh = (name) => fs.mkdtempSync(path.join(BASE, `${name}-`));
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };

// ---------------------------------------------------------------- made-up lockfiles

/** `spec`: { dev: {name: version}, prod: {name: version}, deps: {key: {name: version}}, overrides, extraMeta } */
function lockText({ dev = {}, prod = {}, deps = {}, overrides = {}, meta = {} }) {
  const all = new Set([...Object.entries(dev), ...Object.entries(prod)].map(([n, v]) => `${n}@${v}`));
  for (const [k, d] of Object.entries(deps)) { all.add(k); for (const [n, v] of Object.entries(d)) all.add(`${n}@${v}`); }
  const importer = (label, map) => (Object.keys(map).length ? `    ${label}:\n${Object.entries(map).map(([n, v]) => `      '${n}':\n        specifier: ^${v}\n        version: ${v}\n`).join('')}` : '');
  const keys = [...all].sort();
  return `lockfileVersion: '9.0'\n\n${Object.keys(overrides).length ? `overrides:\n${Object.entries(overrides).map(([k, v]) => `  '${k}': ${v}\n`).join('')}\n` : ''}` +
    `importers:\n\n  .:\n${importer('dependencies', prod)}${importer('devDependencies', dev)}\n` +
    `packages:\n\n${keys.map((k) => `  '${k}':\n    resolution: {integrity: sha512-${k}}\n${meta[k] ?? ''}`).join('\n')}\n` +
    `snapshots:\n\n${keys.map((k) => (deps[k] ? `  '${k}':\n    dependencies:\n${Object.entries(deps[k]).map(([n, v]) => `      '${n}': ${v}\n`).join('')}` : `  '${k}': {}\n`)).join('\n')}`;
}
const WORKSPACE = "packages:\n  - '.'\nallowBuilds:\n  esbuild: true\n";
const manifest = (dev, prod) => `${JSON.stringify({ name: 'made-up', devDependencies: dev, dependencies: prod }, null, 2)}\n`;
const judge = (a, b, extra = {}) => lockChanges({ before: lockText(a), after: lockText(b), workspaceBefore: WORKSPACE, workspaceAfter: WORKSPACE, ...extra });
const needs = (a, b, re, extra) => { const r = judge(a, b, extra); assert.ok(r.reasons.some((x) => re.test(x)), `${re} not in ${JSON.stringify(r.reasons)}`); };

// ---------------------------------------------------------------- does it need a go

const OLD = { dev: { builder: '2.1.0' }, prod: { web: '1.0.0' }, deps: { 'builder@2.1.0': { helper: '3.0.0' }, 'web@1.0.0': { wire: '1.0.0' } } };
const bumped = (o) => ({ ...OLD, ...o });

test('parseYaml reads the shapes pnpm writes and refuses what it cannot', () => {
  assert.deepEqual(parseYaml("a:\n  '@s/x@1': {}\n  b: [linux, \"win32\"]\n  c: {integrity: sha512-x==, tarball: 'https://x/y'}\nl:\n  - 'one'\n  - two\n"),
    { a: { '@s/x@1': {}, b: ['linux', 'win32'], c: { integrity: 'sha512-x==', tarball: 'https://x/y' } }, l: ['one', 'two'] });
  assert.throws(() => parseYaml('a: |\n  text\n'));
  assert.throws(() => parseYaml('a: 1\na: 2\n'));
});

test('a patch or minor update of build-only packages, direct or indirect, needs no go', () => {
  assert.deepEqual(judge(OLD, bumped({ dev: { builder: '2.3.0' }, deps: { 'builder@2.3.0': { helper: '3.0.1' }, 'web@1.0.0': { wire: '1.0.0' } } })).reasons, []);
});

test('a major version, a new package and a 0.x minor each need a go', () => {
  needs(OLD, bumped({ dev: { builder: '3.0.0' }, deps: { 'builder@3.0.0': { helper: '3.0.0' }, 'web@1.0.0': { wire: '1.0.0' } } }), /builder@3\.0\.0: not a patch or minor/);
  needs(OLD, bumped({ dev: { builder: '2.1.0', extra: '1.0.0' } }), /extra@1\.0\.0: a new package/);
  needs({ dev: { tool: '0.4.1' } }, { dev: { tool: '0.5.0' } }, /tool@0\.5\.0: not a patch or minor/);
  assert.deepEqual(judge({ dev: { tool: '0.4.1' } }, { dev: { tool: '0.4.2' } }).reasons, []);
});

test('a runtime package needs a go, also when only an indirect one changes', () => {
  needs(OLD, bumped({ prod: { web: '1.0.1' }, deps: { 'builder@2.1.0': { helper: '3.0.0' }, 'web@1.0.1': { wire: '1.0.0' } } }), /web@1\.0\.1: used by the running app/);
  needs(OLD, bumped({ deps: { 'builder@2.1.0': { helper: '3.0.0' }, 'web@1.0.0': { wire: '1.0.1' } } }), /wire@1\.0\.1: used by the running app/);
});

test('a package that may run an install script, is native or is Electron needs a go', () => {
  needs({ dev: { esbuild: '1.0.0' } }, { dev: { esbuild: '1.0.1' } }, /may run a script at install/);
  needs({ dev: { nat: '1.0.0' } }, { dev: { nat: '1.0.1' }, meta: { 'nat@1.0.1': '    cpu: [x64]\n' } }, /native/);
  needs({ dev: { electron: '1.0.0' } }, { dev: { electron: '1.0.1' } }, /Electron/);
});

test('an unexplained override, an unreadable lockfile, a changed workspace setting or manifest each need a go', () => {
  needs(OLD, bumped({ overrides: { 'ghost@<2': '2.0.0' } }), /override ghost@<2 changed/);
  assert.ok(lockChanges({ before: lockText(OLD), after: 'nonsense: [', workspaceBefore: WORKSPACE, workspaceAfter: WORKSPACE }).reasons.some((r) => /could not be read/.test(r)));
  needs(OLD, OLD, /allowBuilds changed/, { workspaceAfter: `${WORKSPACE}  other: true\n` });
  assert.deepEqual(manifestReasons('package.json', manifest({ a: '1' }, {}), manifest({ a: '2' }, {}), onlyScriptLinesChanged), []);
  assert.equal(manifestReasons('package.json', '{"main":"a"}', '{"main":"b"}', onlyScriptLinesChanged).length, 1);
  assert.equal(manifestReasons('package.json', null, '{}', onlyScriptLinesChanged).length, 1);
  const r = packageChanges({ files: ['.npmrc'], read: (s) => (s === 'before' ? lockText(OLD) : lockText(OLD)), onlyScriptLinesChanged });
  assert.ok(r.goReasons.some((x) => /\.npmrc/.test(x)));
});

// ---------------------------------------------------------------- the made-up code folder

/** A code folder one commit behind its origin; the newer commit updates the build tool. `node_modules` holds the old packages and a link. */
function folder() {
  const base = fresh('repo');
  const origin = path.join(base, 'origin.git'); const seed = path.join(base, 'seed'); const root = path.join(base, 'pi');
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(base, 'init', '-q', '--bare', origin); g(base, 'init', '-q', seed);
  const commit = (version, message) => {
    write(seed, 'package.json', manifest({ builder: `^${version}` }, {}));
    write(seed, 'pnpm-lock.yaml', lockText({ dev: { builder: version } }));
    write(seed, 'pnpm-workspace.yaml', WORKSPACE);
    write(seed, 'code.txt', `${message}\n`);
    g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', message); g(seed, 'push', '-q', origin, 'main');
    return g(seed, 'rev-parse', 'HEAD').trim();
  };
  write(seed, '.gitignore', 'node_modules/\n');
  const start = commit('1.0.0', 'old');
  g(base, 'clone', '-q', origin, root);
  const target = commit('1.1.0', 'new');
  installFake(root, '1.0.0');
  return { base, root, start, target, g: (...a) => g(root, ...a).trim() };
}

function installFake(root, version) {
  write(root, `node_modules/.pnpm/builder@${version}/node_modules/builder/package.json`, JSON.stringify({ version }));
  write(root, 'node_modules/.pnpm/lock.yaml', fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'));
  fs.symlinkSync(path.join(root, 'node_modules', '.pnpm', `builder@${version}`, 'node_modules', 'builder'), path.join(root, 'node_modules', 'builder'), 'junction');
}

const NOW = Date.parse('2026-12-31T12:00:00Z');
const APPLY = (f, more = {}) => ({ repo: f.root, apply: true, target: f.target, sender: 'worker', lead: 'lead', decision: 'D-7', noticeSent: '2026-12-31T11:50:00Z', qualityIdle: 'p/1#2', ...more });

/** The real tool and the real fast-forward; only the package manager, the app, the processes and the chat are made up. */
function context(f, o = {}) {
  const git = makeGit(f.root);
  const w = { pings: [], notices: [], logs: [], installs: 0, starts: [], appChecks: 0, recovery: path.join(f.base, 'recovery') };
  const appState = () => { w.appChecks += 1; return o.appOpen?.(w) ? { appOpen: true, reasons: ['made up'] } : { appOpen: false, reasons: [] }; };
  const chat = async (app, command) => {
    if (app === 'org-chart') return { collaborator: { id: 'worker' } };
    if (app === 'chat' && command === 'send') { w.notices.push(command); return { ping: `p/1#${w.notices.length}` }; }
    if (app === 'chat') return { pings: o.replies ?? [] };
    return {};
  };
  w.ctx = {
    root: f.root, git, log: (m) => w.logs.push(m), recoveryBase: w.recovery,
    deps: {
      appOpen: appState,
      processes: () => o.processes ?? [],
      move: async (pin, run) => { const out = await ff({ pin, ownRun: run }); o.afterMove?.(w); return out; },
      install: (run) => { w.installs += 1; o.duringInstall?.(w, run); installFake(f.root, '1.1.0'); if (o.installFails) throw new Error('the install failed'); },
      checkInstalled: () => checkInstalled(f.root),
      smoke: () => { if (o.smokeFails) throw new Error('native module'); },
      startCheck: (out) => { w.starts.push(path.basename(out)); if (o.startFails?.(path.basename(out))) throw new Error('no window'); },
      ping: async (body) => { if (o.pingFails) throw new Error('chat down'); w.pings.push(body); },
      rename: o.rename ?? fs.renameSync,
      leftovers: () => ({ deleted: [], kept: [], failed: [] }),
      lock: (fn) => fn(),
      now: () => NOW,
      stamp: () => 'run1',
    },
  };
  // The fast-forward as the tool runs it (with a pin and its own run) and as the hourly task runs it (neither).
  async function ff(more = {}) {
    const quiet = mock.method(console, 'log', () => {});
    try {
      return await fastForward({ root: f.root, sender: 'worker', lead: 'lead', ...more, deps: { git, fsx: realFsx(), app: chat, sleep: async () => {}, now: () => NOW, stamp: () => 'S', quarantineDir: path.join(f.base, 'q'), unfinished: () => unfinishedRuns(f.root, w.recovery), hooks: { make: () => fresh('hooks'), remove: (d) => fs.rmdirSync(d) } } });
    } finally { quiet.mock.restore(); }
  }
  w.hourly = () => ff();
  return w;
}

const changesOf = async (f) => { const w = context(f); const out = await main({ repo: f.root, target: f.target }, w.ctx); return out.found.changes.fingerprint; };
const apply = async (f, o = {}, more = {}) => {
  const changes = await changesOf(f);
  const w = context(f, o);
  const before = await inventory(f.root, ['node_modules']);
  const out = await main(APPLY(f, { changes, ...more }), w.ctx);
  return { out, w, before };
};
const version = (f) => JSON.parse(fs.readFileSync(path.join(f.root, 'node_modules', 'builder', 'package.json'), 'utf8')).version;
const untouched = async (f, before) => { assert.equal(f.g('rev-parse', 'HEAD'), f.start); assert.deepEqual(await inventory(f.root, ['node_modules']), before); };

test('the dry run says what it would do and changes nothing', async () => {
  const f = folder(); const before = await inventory(f.root, ['node_modules']);
  const w = context(f);
  const out = await main({ repo: f.root }, w.ctx);
  assert.equal(out.exit, 0, w.logs.join('\n'));
  assert.equal(out.found.target, f.target);
  assert.deepEqual(out.found.changes.added, ['builder@1.1.0']);
  assert.deepEqual(out.found.changes.goReasons, []);
  assert.equal(w.pings.length + w.notices.length + w.installs, 0);
  await untouched(f, before);
});

test('--apply moves to the target, installs, checks, test-starts and keeps the old packages', async () => {
  const f = folder();
  const { out, w } = await apply(f);
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.equal(f.g('rev-parse', 'HEAD'), f.target);
  assert.equal(version(f), '1.1.0');
  assert.deepEqual(w.starts, ['start']);
  assert.ok(fs.existsSync(path.join(out.run, 'old', 'node_modules', '.pnpm', 'builder@1.0.0')), 'the old packages are kept');
  assert.equal(w.pings.length, 2, 'the Tech Lead at the rename and at the end');
  assert.deepEqual(unfinishedRuns(f.root, w.recovery), [], 'allowed again after kept');
  assert.match(w.pings[1], new RegExp(`${f.target.slice(0, 9)}; test start passed`));
});

test('every stop before the rename leaves everything as it was', async () => {
  const cases = [
    ['the app is open', { appOpen: () => true }],
    ['no decision item', {}, { decision: undefined }],
    ['notice 4 minutes ago', {}, { noticeSent: '2026-12-31T11:56:00Z' }],
    ['notice without a zone', {}, { noticeSent: '2026-12-31T11:00:00' }],
    ['other package changes', {}, { changes: 'deadbeef0000' }],
    ['no Quality answer', {}, { qualityIdle: undefined }],
    ['a short target', {}, { target: 'abc1234' }],
    ['a busy worktree', {}, {}, (f) => { const wt = path.join(f.root, '.worktrees', 'other'); f.g('worktree', 'add', '-q', '--detach', wt); return { processes: [{ pid: 99999, parent: 1, line: `node ${wt}\\x.mjs` }] }; }],
    ['a changed file', {}, {}, (f) => { write(f.root, 'code.txt', 'edited\n'); return {}; }],
    ['a STOP reply to the notice', { replies: [{ sender: { id: 'lead' }, body: 'STOP', ref: 'p/1#9' }] }],
  ];
  for (const [name, o, more = {}, prepare] of cases) {
    const f = folder();
    const changes = await changesOf(f);
    const w = context(f, { ...o, ...(prepare?.(f) ?? {}) });
    const before = await inventory(f.root, ['node_modules']);
    const out = await main(APPLY(f, { changes, ...more }), w.ctx);
    assert.equal(out.exit, 2, `${name}: ${JSON.stringify(out)}`);
    assert.equal(w.installs, 0, name);
    await untouched(f, before);
  }
});

test('a change that needs a go is refused without one and runs with one', () => {
  const found = { changes: { fingerprint: 'x', goReasons: ['a major version'] } };
  const opts = APPLY({ root: '.', target: 'a'.repeat(40) }, { changes: 'x' });
  assert.match(applyProblems(opts, found, NOW).join(), /go is needed.*a major version/);
  assert.deepEqual(applyProblems({ ...opts, go: 't/1#2' }, found, NOW), []);
});

test('the app opened after the move and before the rename: stop, and touch no package', async () => {
  const f = folder(); let moved = false;
  const { out, w, before } = await apply(f, { afterMove: () => { moved = true; }, appOpen: () => moved });
  assert.equal(out.exit, 3, JSON.stringify(out));
  assert.equal(w.installs, 0);
  assert.equal(f.g('rev-parse', 'HEAD'), f.target, 'no files move under an open app');
  assert.deepEqual(await inventory(f.root, ['node_modules']), before);
  assert.match(w.pings.at(-1), /before any package was touched.*--resume-back/);
  const later = context(f);
  const refused = await later.hourly();
  assert.equal(refused.action, 'install-unfinished', 'the hourly task leaves a moved, uninstalled folder alone');
  assert.match(refused.reasons[0], /run1/);
  assert.equal((await main({ resumeBack: true, recovery: out.run }, later.ctx)).exit, 20, 'once the app is closed it goes back');
  await untouched(f, before);
});

test('a failed install, check or app start goes back fully: the starting commit, then the old packages, then a test start', async () => {
  for (const [name, o] of [['install', { installFails: true }], ['native modules', { smokeFails: true }], ['app start', { startFails: (label) => label === 'start' }], ['the rename ping', { pingFails: true }]]) {
    const f = folder();
    const { out, w, before } = await apply(f, o);
    assert.equal(out.exit, 20, `${name}: ${JSON.stringify(out)}`);
    await untouched(f, before);
    assert.equal(version(f), '1.0.0', name);
    assert.equal(f.g('status', '--porcelain', '--untracked-files=no'), '', name);
    assert.equal(w.starts.at(-1), 'start-back', name);
  }
});

test('a rename that fails undoes the ones before it, and the run goes back', async () => {
  const dir = fresh('rename'); write(dir, 'a/f', '1'); write(dir, 'b/f', '2');
  let n = 0;
  assert.throws(() => renameAll([[path.join(dir, 'a'), path.join(dir, 'x', 'a')], [path.join(dir, 'b'), path.join(dir, 'x', 'b')]], (from, to) => { n += 1; if (n === 2) throw new Error('EPERM'); fs.renameSync(from, to); }), /1 before it were undone/);
  assert.ok(fs.existsSync(path.join(dir, 'a', 'f')) && fs.existsSync(path.join(dir, 'b', 'f')));
  const f = folder();
  const { out, before } = await apply(f, { rename: () => { throw new Error('EBUSY'); } });
  assert.equal(out.exit, 20, JSON.stringify(out));
  await untouched(f, before);
});

test('going back that git refuses, or that finds the app open, stops for a person and forces nothing', async () => {
  const f = folder();
  const edited = await apply(f, { installFails: true, duringInstall: () => write(f.root, 'code.txt', 'the PI typed this\n') });
  assert.equal(edited.out.exit, 21, JSON.stringify(edited.out));
  assert.equal(f.g('rev-parse', 'HEAD'), f.target);
  assert.equal(fs.readFileSync(path.join(f.root, 'code.txt'), 'utf8'), 'the PI typed this\n');
  assert.match(edited.w.pings.at(-1), /needs a person/);

  const g = folder(); let installing = false;
  const open = await apply(g, { installFails: true, duringInstall: () => { installing = true; }, appOpen: () => installing });
  assert.equal(open.out.exit, 21);
  assert.equal(g.g('rev-parse', 'HEAD'), g.target);
});

test('going back leaves a folder this run did not put there, or one with a changed file, exactly as it is', async () => {
  // The folder moved on to a third commit during the install.
  const f = folder(); let third;
  const on = await apply(f, { installFails: true, duringInstall: () => { write(f.root, 'later.txt', 'x\n'); f.g('add', 'later.txt'); f.g('commit', '-q', '-m', 'third'); third = f.g('rev-parse', 'HEAD'); } });
  assert.equal(on.out.exit, 21, JSON.stringify(on.out));
  assert.equal(f.g('rev-parse', 'HEAD'), third);
  assert.equal(version(f), '1.1.0', 'no package moved either');

  // A changed file that the two commits don't differ in: `reset --keep` alone would carry it along.
  const g = folder();
  const changed = await apply(g, { installFails: true, duringInstall: () => write(g.root, '.gitignore', 'node_modules/\n# typed\n') });
  assert.equal(changed.out.exit, 21, JSON.stringify(changed.out));
  assert.equal(g.g('rev-parse', 'HEAD'), g.target);
  assert.match(changed.out.reasons[0], /changed files/);
});

test('going back uses reset --keep, never --hard', async () => {
  const f = folder(); const changes = await changesOf(f);
  const w = context(f, { installFails: true });
  const calls = []; const git = w.ctx.git;
  w.ctx.git = (argv, env) => { calls.push(argv); return git(argv, env); };
  assert.equal((await main(APPLY(f, { changes }), w.ctx)).exit, 20);
  const resets = calls.filter((a) => a.includes('reset'));
  assert.equal(resets.length, 1);
  assert.ok(resets[0].includes('--keep') && !resets[0].includes('--hard'), resets[0].join(' '));
});

test('restored packages that differ from before stop for a person', async () => {
  const f = folder();
  const { out, w } = await apply(f, { installFails: true, duringInstall: (_, run) => write(run, 'old/node_modules/stray.txt', 'x') });
  assert.equal(out.exit, 21, JSON.stringify(out));
  assert.match(out.reasons[0], /differ from before/);
  assert.match(w.pings.at(-1), /needs a person/);
});

test('a node_modules the install created is moved away when going back', () => {
  const root = fresh('made'); const run = fresh('run');
  write(root, 'node_modules/new', 'n'); write(root, 'sub/node_modules/new', 'n'); write(run, 'old/node_modules/old', 'o');
  restorePackages(run, { root, dirs: ['node_modules', 'sub/node_modules'], existing: ['node_modules'] });
  assert.ok(!fs.existsSync(path.join(root, 'sub', 'node_modules')));
  assert.deepEqual(fs.readdirSync(path.join(root, 'node_modules')), ['old']);
});

test('--resume-back refuses a run of another folder, and an unfinished run of another folder does not block', async () => {
  const f = folder(); const other = folder(); const w = context(f);
  write(w.recovery, 'run9/state.json', JSON.stringify({ root: other.root, phase: 'installing' }));
  const out = await main({ resumeBack: true, recovery: path.join(w.recovery, 'run9') }, w.ctx);
  assert.equal(out.exit, 2);
  assert.match(out.reasons[0], /that run was for/);
  assert.deepEqual(unfinishedRuns(f.root, w.recovery), []);
  assert.equal(unfinishedRuns(other.root, w.recovery).length, 1);
});

test('the real fast-forward reads the run records (realDeps wires it)', () => {
  const home = fresh('home'); const root = fresh('code');
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home; process.env.USERPROFILE = home;
  try {
    write(home, '.interweave-daemon/devops-recovery/pi-package-install/run1/state.json', JSON.stringify({ root, phase: 'moved' }));
    assert.deepEqual(realDeps(root, { lockFile: null }).unfinished(), [path.join(home, '.interweave-daemon', 'devops-recovery', 'pi-package-install', 'run1')]);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('the app opened after the rename: finish, skip the test start and say so', async () => {
  const f = folder(); let installing = false;
  const { out, w } = await apply(f, { duringInstall: () => { installing = true; }, appOpen: () => installing });
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.equal(out.action, 'installed-not-test-started');
  assert.deepEqual(w.starts, []);
  assert.match(w.pings.at(-1), /OPENED DURING THE INSTALL/);
});

test('a run that was killed is taken back with --resume-back, and blocks a new run until then', async () => {
  const f = folder(); let kill = true;
  const changes = await changesOf(f);
  const before = await inventory(f.root, ['node_modules']);
  const w = context(f, { duringInstall: () => { if (kill) throw Object.assign(new Error('x'), { killed: true }); } });
  w.ctx.deps.install = () => new Promise(() => { installFake(f.root, '1.1.0'); });   // never returns: the process dies here
  const dead = main(APPLY(f, { changes }), w.ctx);
  for (let i = 0; i < 500 && !fs.existsSync(path.join(f.root, 'node_modules', '.pnpm', 'builder@1.1.0')); i += 1) await new Promise((r) => setTimeout(r, 20));
  void dead; kill = false;
  const second = context(f);
  const blocked = await main(APPLY(f, { changes }), second.ctx);
  assert.match(blocked.reasons.join(), /did not finish: --resume-back/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(second.recovery, 'run1', 'state.json'), 'utf8')).phase, 'installing');
  assert.equal((await second.hourly()).action, 'install-unfinished');
  const out = await main({ resumeBack: true, recovery: path.join(second.recovery, 'run1') }, second.ctx);
  assert.equal(out.exit, 20, JSON.stringify(out));
  await untouched(f, before);
  assert.notEqual((await second.hourly()).action, 'install-unfinished', 'allowed again after back-done');
  assert.equal((await main({ resumeBack: true, recovery: path.join(second.recovery, 'run1') }, second.ctx)).exit, 2, 'a finished run is not taken back twice');
});

test('a data copy that cannot be deleted does not stop --resume-back: it goes back, then fails', async () => {
  const f = folder(); let moved = false;
  const { out, w, before } = await apply(f, { afterMove: () => { moved = true; }, appOpen: () => moved });
  const later = context(f);
  later.ctx.deps.leftovers = () => ({ deleted: [], kept: [], failed: [{ name: 'run-x', why: 'EPERM' }] });
  const back = await main({ resumeBack: true, recovery: out.run }, later.ctx);
  assert.equal(back.exit, 21);
  assert.equal(back.action, 'went-back');
  assert.match(back.reasons.join(), /run-x \(EPERM\)/);
  assert.match(later.pings.at(-1), /could not be deleted/);
  await untouched(f, before);
  assert.ok(w);
});

test('a run record that cannot be read refuses the hourly move', async () => {
  const f = folder(); const w = context(f);
  write(w.recovery, 'broken/state.json', '{ not json');
  const out = await w.hourly();
  assert.equal(out.action, 'install-unfinished');
  assert.match(out.reasons[0], /could not be read/);
  assert.equal(f.g('rev-parse', 'HEAD'), f.start);
});

test('the code folder\'s own copy of the tool is refused', async () => {
  const f = folder(); const w = context(f); w.ctx.here = path.join(f.root, 'operations', 'devops');
  const out = await main({ repo: f.root }, w.ctx);
  assert.match(out.reasons[0], /run it from a worktree/);
});

test('the test start fails on a page error, and passes without one', async () => {
  const page = (errors) => {
    let onError;
    return { win: { on: (_, fn) => { onError = fn; }, waitForFunction: async () => { for (const e of errors) onError(e); }, waitForTimeout: async () => {}, evaluate: async () => ({ title: 't', chars: 900, buttons: 3 }) }, shot: async () => {}, note: () => {} };
  };
  await startScenario(page([]));
  await assert.rejects(startScenario(page([new Error('boom')])), /1 error.*boom/);
});

test('which worktrees share the packages, and which are in use', () => {
  const f = folder(); const wt = (n) => path.join(f.root, '.worktrees', n);
  write(wt('own'), 'node_modules/.pnpm/x', ''); fs.mkdirSync(wt('none'), { recursive: true });
  fs.mkdirSync(wt('linked'), { recursive: true }); fs.symlinkSync(path.join(f.root, 'node_modules'), path.join(wt('linked'), 'node_modules'), 'junction');
  const outside = fresh('outside');
  assert.deepEqual(sharingWorktrees(f.root, [f.root, wt('own'), wt('none'), wt('linked'), outside]), [wt('none'), wt('linked')]);
  const procs = [{ pid: 10, parent: 1, line: `node ${wt('none')}/a.js` }, { pid: 11, parent: 1, line: `code ${wt('linked')}-2` }, { pid: 20, parent: 21, line: `node ${wt('linked')}/tool.mjs` }, { pid: 21, parent: 1, line: `bash ${wt('linked')}` }];
  assert.deepEqual(busyWorktrees([wt('none'), wt('linked')], procs, 20), [wt('none')], 'itself, its parents and a longer name do not count');
});

test('the command line refuses what it does not know', () => {
  assert.throws(() => parseArgs(['--repo', 'x', '--force']), /unknown/);
  assert.throws(() => parseArgs(['--apply']), /--repo/);
  assert.throws(() => parseArgs(['--repo', '--apply']), /incomplete/);
  assert.deepEqual(parseArgs(['--repo', 'x', '--apply']), { repo: 'x', apply: true });
});

// ---------------------------------------------------------------- the data copy (rules: t/3857#6)

const acl = () => ({ me: 'S-1-5-21-1', allow: ['S-1-5-21-1', 'S-1-5-18'] });
const gone = () => ({ alive: false, startTime: null });
const going = () => ({ alive: true, startTime: 'T' });
function leftover(parent, name, { marker = true } = {}) {
  write(parent, `${name}/data/secret.txt`, 's');
  if (marker) write(parent, `${name}/${MARKER}`, JSON.stringify({ pid: 4242, startTime: 'T' }));
  return path.join(parent, name);
}

test('only a marked run folder whose run is over is deleted; a folder without the marker survives', () => {
  assert.match(newRunId(NOW, 'abcd1234'), RUN_ID);
  const parent = fresh('parent');
  const dead = leftover(parent, newRunId(NOW, '00000001'));
  const unmarked = leftover(parent, newRunId(NOW, '00000002'), { marker: false });
  const other = leftover(parent, 'my-notes');
  const out = deleteLeftovers(parent, { procInfo: gone });
  assert.deepEqual(out.deleted, [path.basename(dead)]);
  assert.ok(!fs.existsSync(dead) && fs.existsSync(unmarked) && fs.existsSync(other));
  assert.equal(out.kept.length, 2);
});

test('a running run\'s copy survives', () => {
  const parent = fresh('parent'); const dir = leftover(parent, newRunId(NOW, '00000003'));
  assert.deepEqual(deleteLeftovers(parent, { procInfo: going }).deleted, []);
  assert.ok(fs.existsSync(dir));
});

test('a junction is removed as a link: what it points to survives', () => {
  const parent = fresh('parent'); const real = fresh('real'); write(real, 'keep.txt', 'k');
  const dir = leftover(parent, newRunId(NOW, '00000004'));
  fs.symlinkSync(real, path.join(dir, 'data', 'link'), 'junction');
  assert.equal(deleteLeftovers(parent, { procInfo: gone }).deleted.length, 1);
  assert.equal(fs.readFileSync(path.join(real, 'keep.txt'), 'utf8'), 'k');
});

test('the copy leaves out repositories, large folders and links, and keeps five small debates', () => {
  const from = fresh('data'); const to = path.join(fresh('to'), 'data'); const elsewhere = fresh('elsewhere'); write(elsewhere, 'x', 'x');
  for (const f of ['taxonomy/a.json', 'sub/.git/config', '.git/config', 'users/u.json', 'claims/c.json']) write(from, f, '{}');
  for (let i = 0; i < 7; i += 1) { write(from, `debates/d${i}.json`, '{}'); fs.utimesSync(path.join(from, `debates/d${i}.json`), 1000 + i, 1000 + i); }
  write(from, 'debates/huge.json', 'x'.repeat(3 * 1024 * 1024));
  fs.symlinkSync(elsewhere, path.join(from, 'linked'), 'junction');
  copyData(from, to);
  assert.deepEqual(fs.readdirSync(to).sort(), ['debates', 'sub', 'taxonomy']);
  assert.deepEqual(fs.readdirSync(path.join(to, 'sub')), []);
  assert.deepEqual(fs.readdirSync(path.join(to, 'debates')).sort(), ['d2.json', 'd3.json', 'd4.json', 'd5.json', 'd6.json']);
});

test('a failed step still deletes the copy; a copy that cannot be deleted is an error naming it', async () => {
  const parent = fresh('parent'); const data = fresh('data'); write(data, 'a.json', '{}');
  let seen;
  await assert.rejects(withDataCopy({ parent, dataRoot: data, acl, procInfo: going }, async ({ data: d }) => { seen = d; assert.ok(fs.existsSync(path.join(d, 'a.json'))); throw new Error('no window'); }), /no window/);
  assert.ok(!fs.existsSync(path.dirname(seen)));
  await assert.rejects(withDataCopy({ parent, dataRoot: data, acl, procInfo: going, rm: () => { throw new Error('EPERM'); } }, async () => 1), (e) => /COULD NOT BE DELETED/.test(e.message) && e.copyLeft.startsWith(parent));
});

test('a parent others may open gets no copy', async () => {
  const parent = fresh('parent');
  const open = () => ({ me: 'S-1-5-21-1', allow: ['S-1-5-21-1', 'S-1-1-0'] });
  assert.match(parentProblem(parent, { acl: open }), /open to others \(S-1-1-0\)/);
  await assert.rejects(withDataCopy({ parent, dataRoot: fresh('data'), acl: open }, async () => assert.fail('copied')), /open to others/);
  assert.deepEqual(fs.readdirSync(parent), []);
});
