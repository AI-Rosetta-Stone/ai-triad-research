// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/645: launch the desktop app ITSELF with Playwright's Electron mode, run a scenario, write screenshots.
// It never attaches to an app it didn't start (the reason electron-mcp was rejected, TL p/10#301). Playwright
// drives the app it launches over a localhost-only debugging port, which closes with the app.
// Test-only stubs (dialog results, IPC handler overrides) are applied at run time from the scenario, in this
// process's control of the launched app. Nothing here is part of a shipped build.
//
// Security conditions (t/644, p/306#2), enforced below:
//   - the app gets an allowlisted environment, never this shell's (no AI or GitHub credentials);
//   - the app runs on a throwaway --user-data-dir, never the PI's profile;
//   - --data-root is required and must be a scratch copy: not the real ai-triad-data tree, not a git clone
//     (except a made-up topic with no remote, behind --made-up-topic: see madeUpTopicProblem, t/3470);
//   - --out must be outside the repo.
//
// Usage (from taxonomy-editor/):
//   node scripts/electron-capture/capture.mjs --scenario <file.mjs> --out <dir> --data-root <scratch dir> [--exe <path> | --built | --dev]
//     --exe        the app to launch; default: release/win-unpacked/<product>.exe (run `npm run pack` first)
//     --built      launch this tree's built app unpackaged with --review-mode: no dev server, no port (t/3194; needs `npm run build`)
//     --dev        launch the dev build instead (`electron .`; needs `npm run build:main` and `npm run dev:vite` of THIS tree
//                  on :5173; the app hardcodes that port, so the harness checks the server on it serves this tree's files)
//     --timeout-ms  stop the run, and close the app, after this long (default 300000)
//     --data-root  AI_TRIAD_DATA_ROOT for the app: a scratch copy of the data, required
//   Exit 0 when the scenario finishes; 1 with harness.log and error.png in --out otherwise; 2 on bad arguments or
//   when the tree can't be launched (unbuilt, or --dev with another tree's server on :5173). t/1373: Electron is never
//   started in those cases, and the app this harness launched is closed on every way out (done, error, SIGINT/SIGTERM, timeout).
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { connect } from 'node:net';
import { request } from 'node:http';

const teDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = resolve(teDir, '..');

/** t/1541: the apps --dev may drive, by folder name under the repo root, each with the Vite port its main process hardcodes. An allowlist, not a
 *  free path: the harness runs the app's own code, so it only launches a folder of THIS checkout that is named here. */
export const CAPTURE_APPS = { 'taxonomy-editor': { port: 5173 }, 'summary-viewer': { port: 5175 } };

/** `--app-dir` (a name in CAPTURE_APPS, or the path of that folder in this checkout) to { dir, port }, or { problem }. */
export function resolveAppDir(value, root = repoRoot, defaultDir = teDir) {
  if (value === undefined) return { dir: defaultDir, port: CAPTURE_APPS['taxonomy-editor'].port };
  const name = Object.keys(CAPTURE_APPS).find((n) => value === n || resolve(value) === resolve(root, n));
  if (!name) return { problem: `--app-dir ${value} is not one of ${Object.keys(CAPTURE_APPS).join(', ')} in this checkout (${root})` };
  return { dir: resolve(root, name), port: CAPTURE_APPS[name].port };
}

/** Environment variables the launched app may see. Everything else (API keys, tokens) is withheld. */
export const ENV_ALLOWLIST = [
  'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'SystemDrive', 'ComSpec', 'COMSPEC', 'PATH', 'Path', 'PATHEXT',
  'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'OS', 'LANG', 'LC_ALL', 'TZ', 'DISPLAY', 'XDG_RUNTIME_DIR',
];

/** The app's environment: the allowlist plus the two scratch roots, so neither the real data nor the real sources tree is reachable by env (t/1550). */
export function captureEnv(source, dataRoot, sourcesRoot) {
  return { ...allowlistedEnv(source), AI_TRIAD_DATA_ROOT: dataRoot, AI_TRIAD_SOURCES_ROOT: sourcesRoot };
}

export function allowlistedEnv(source) {
  const env = {};
  for (const k of ENV_ALLOWLIST) if (source[k] !== undefined) env[k] = source[k];
  return env;
}

/** True when `child` is `parent` or inside it. */
export function isWithin(child, parent) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };

/** The main checkout that owns `root`: in a worktree `git rev-parse --git-common-dir` is `<main>/.git`, so its
 *  parent is the main checkout. `root` itself when it is the main checkout, or when git can't say: that fallback WARNs,
 *  because from a worktree it means the main checkout's `.aitriad.json` is not consulted (t/743, Security p/246#15). */
export function mainCheckoutOf(root = repoRoot, warn = console.warn) {
  try {
    const common = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return common ? dirname(common) : root;
  } catch (err) {
    const reason = err instanceof Error ? (err.message.split(/\r?\n/)[0] ?? err.message) : String(err);
    warn(`WARN electron-capture: git rev-parse --git-common-dir failed in ${root} (${reason}); treating it as the main checkout, so a worktree's main-checkout data_root is not resolved`);
    return root;
  }
}

/** The real data trees a capture must never run against: .aitriad.json's data_root and this shell's AI_TRIAD_DATA_ROOT.
 *  `.aitriad.json`'s data_root is relative ("../ai-triad-data"), so from a worktree it is resolved against both the
 *  worktree and the main checkout; protecting both is the safe side, and the main checkout's is the real one (t/743).
 *  WARNs through `warn` when the configured data_root exists in neither place, so a guard that protects nothing is visible. */
export function protectedDataRoots(root = repoRoot, env = process.env, warn = console.warn, mainRoot = mainCheckoutOf(root, warn)) {
  return protectedRootsFor('data_root', 'AI_TRIAD_DATA_ROOT', root, env, warn, mainRoot);
}

/** t/1541 (Security p/246#78): the real sources tree (.aitriad.json's sources_root, and this shell's AI_TRIAD_SOURCES_ROOT), by the same rules. */
export function protectedSourcesRoots(root = repoRoot, env = process.env, warn = console.warn, mainRoot = mainCheckoutOf(root, warn)) {
  return protectedRootsFor('sources_root', 'AI_TRIAD_SOURCES_ROOT', root, env, warn, mainRoot);
}

function protectedRootsFor(cfgKey, envVar, root, env, warn, mainRoot) {
  const roots = [];
  let cfgFound = false;
  for (const base of new Set([root, mainRoot])) {
    try {
      const cfg = JSON.parse(readFileSync(join(base, '.aitriad.json'), 'utf8'));
      cfgFound = true;
      if (cfg[cfgKey]) roots.push(resolve(base, cfg[cfgKey]));
    } catch { /* no .aitriad.json here: nothing configured to protect beyond the env var */ }
  }
  if (cfgFound && roots.length > 0 && !roots.some((r) => existsSync(r))) {
    warn(`WARN electron-capture: .aitriad.json ${cfgKey} resolves to ${roots.join(' and ')}, which does not exist; the guard for it protects nothing from it`);
  }
  if (env[envVar]) roots.push(resolve(env[envVar]));
  return [...new Set(roots.map(real))];
}

/** The nearest ancestor of `p` (or `p` itself) that is a git checkout (has a .git dir or file), or null. */
export function enclosingRepo(p) {
  for (let dir = resolve(p); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** Why `dataRoot` is refused, or null when it is an acceptable scratch copy. */
export function dataRootProblem(dataRoot, protectedRoots, flag = '--data-root') {
  const p = real(dataRoot);
  if (!existsSync(p)) return `${flag} ${p} does not exist`;
  const hit = protectedRoots.find((r) => isWithin(p, r) || isWithin(r, p));
  if (hit) return `${flag} ${p} overlaps the real data tree ${hit}; use a scratch copy`;
  const repo = enclosingRepo(p);
  if (repo) return `${flag} ${p} is inside the git checkout ${repo}; use a plain scratch copy outside any repo so nothing can be pushed`;
  return null;
}

/** Runs git in `dir` without the shell's GIT_* variables, which would point it at another repository. */
function gitIn(dir, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Every `.git` under `dir`; a link anywhere inside is reported, since it could lead into a repository or a real tree. */
function walkTopic(dir, found = { repos: [], links: [] }) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) found.links.push(path);
    else if (entry.name.toLowerCase() === '.git') found.repos.push(path);
    else if (entry.isDirectory()) walkTopic(path, found);
  }
  return found;
}

const DESTINATION_SETTING = /^(core\.worktree|remote\.pushdefault|branch\..*\.(push)?remote)$/i;

/** Why `dotGit`'s repository could reach somewhere else, or null. */
function repositoryProblem(dotGit) {
  const stat = lstatSync(dotGit);
  if (!stat.isDirectory()) return `${dotGit} is not a real folder, so it points at another repository`;
  const [link] = walkTopic(dotGit).links; // e.g. objects or refs linked into another repository (Quality on #8843)
  if (link) return `${dotGit} holds a link: ${link}`;
  for (const pointer of ['commondir', join('objects', 'info', 'alternates')]) {
    if (existsSync(join(dotGit, pointer))) return `${dotGit} has ${pointer.replaceAll('\\', '/')}, which points at another repository`;
  }
  try {
    const repo = dirname(dotGit);
    const remotes = gitIn(repo, 'remote');
    if (remotes !== '') return `${repo} has a remote (${remotes.split(/\r?\n/).join(', ')}), so it can be pushed`;
    // A push destination needs no remote, and core.worktree points git at another tree (Security, t/3470#3).
    const setting = gitIn(repo, 'config', '--list', '--name-only').split(/\r?\n/).find((name) => DESTINATION_SETTING.test(name));
    return setting ? `${repo} has ${setting} in its git config, which names a push destination or another tree` : null;
  } catch (err) {
    return `git could not list the remotes of ${dirname(dotGit)}: ${err instanceof Error ? err.message.split(/\r?\n/)[0] : String(err)}`;
  }
}

/** t/3470 (Security, t/3195#18): a made-up topic is a git repository, so it may be the data root only when nothing in it can
 *  be pushed anywhere: it is its own repository top, holds no repository but its own and `sources/`, no link, no remote
 *  and no pointer to another repository. That the content is made up is the caller's word; the harness can't tell. */
export function madeUpTopicProblem(dataRoot, protectedRoots, throwawayRoots = [tmpdir(), 'C:\\tmp']) {
  const flag = '--data-root';
  const p = real(dataRoot);
  if (!existsSync(p)) return `${flag} ${p} does not exist`;
  const hit = protectedRoots.find((r) => isWithin(p, r) || isWithin(r, p));
  if (hit) return `${flag} ${p} overlaps the real tree ${hit}; --made-up-topic takes a throwaway topic`;
  // A real topic is also a repository with no remote, so only a throwaway place will do (Security, t/3470#3).
  if (!throwawayRoots.map(real).some((r) => p !== r && isWithin(p, r))) return `${flag} ${p} is not in a throwaway folder (${throwawayRoots.join(' or ')})`;
  const outer = enclosingRepo(dirname(p));
  if (outer) return `${flag} ${p} is inside the git checkout ${outer}; make the topic outside every repository`;
  if (!existsSync(join(p, '.git'))) return `${flag} ${p} is not the top of a repository; drop --made-up-topic for a plain scratch copy`;
  const { repos, links } = walkTopic(p);
  if (links.length) return `${flag} ${p} holds a link: ${links[0]}`;
  const own = [join(p, '.git'), join(p, 'sources', '.git')];
  const nested = repos.find((r) => !own.includes(r));
  if (nested) return `${flag} ${p} holds another repository: ${nested}`;
  for (const dotGit of repos) {
    const problem = repositoryProblem(dotGit);
    if (problem) return `${flag}: ${problem}`;
  }
  return null;
}

function main() {
  const { values: args } = parseArgs({
    options: {
      scenario: { type: 'string' }, out: { type: 'string' }, exe: { type: 'string' },
      dev: { type: 'boolean', default: false }, built: { type: 'boolean', default: false }, 'data-root': { type: 'string' }, 'timeout-ms': { type: 'string' }, 'app-dir': { type: 'string' }, 'sources-root': { type: 'string' },
      'made-up-topic': { type: 'boolean', default: false },
    },
  });
  const usage = (why) => {
    if (why) console.error(`capture: ${why}`);
    console.error('usage: capture.mjs --scenario <file.mjs> --out <dir outside the repo> --data-root <scratch copy> --sources-root <scratch dir> [--exe <path> | --built | --dev [--app-dir taxonomy-editor|summary-viewer]] [--made-up-topic]');
    process.exit(2);
  };
  if (!args.scenario || !args.out || !args['data-root']) usage('--scenario, --out and --data-root are required');
  if (args.built && (args.dev || args.exe !== undefined)) usage('--built is its own way to launch; drop --dev and --exe');
  if (args['app-dir'] !== undefined && !args.dev) usage('--app-dir only applies with --dev (a packed app is chosen with --exe)');
  const app = resolveAppDir(args['app-dir']);
  if (app.problem) usage(app.problem);
  const out = resolve(args.out);
  const repo = enclosingRepo(out);
  if (repo) usage(`--out ${out} is inside the git checkout ${repo}; write shots outside any repo`);
  const dataProblem = args['made-up-topic']
    ? madeUpTopicProblem(args['data-root'], [...protectedDataRoots(), ...protectedSourcesRoots()])
    : dataRootProblem(args['data-root'], protectedDataRoots());
  if (dataProblem) usage(dataProblem);
  // t/1541, t/1550 (Security p/246#78, #80): both apps resolve their sources dir from AI_TRIAD_SOURCES_ROOT first, else .aitriad.json's sources_root
  // (the real tree), and some features write there. So a scratch sources dir is always required, checked like --data-root.
  if (args['sources-root'] === undefined) usage(`--sources-root <scratch dir> is required (${basename(app.dir)} would otherwise read and write the real sources tree)`);
  const srcProblem = dataRootProblem(args['sources-root'], protectedSourcesRoots(), '--sources-root');
  if (srcProblem) usage(srcProblem);
  const timeoutMs = args['timeout-ms'] === undefined ? 300_000 : Number(args['timeout-ms']);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) usage('--timeout-ms must be a positive number');
  return { args, out, dataRoot: real(args['data-root']), sourcesRoot: real(args['sources-root']), timeoutMs, app };
}

/** t/1373: the file package.json's "main" names must exist before Electron starts, or Electron shows its own
 *  "Error launching app" dialog on the user's screen. Returns a Goal/Problem/Location/Next Steps text, or null when built. */
export function unbuiltProblem(dir = teDir) {
  const pkg = join(dir, 'package.json');
  let main;
  try { main = JSON.parse(readFileSync(pkg, 'utf8')).main; } catch (err) {
    return `Goal: launch the app from ${dir}\nProblem: package.json can't be read (${err && err.message})\nLocation: ${pkg}\nNext Steps: run from taxonomy-editor/ of a checkout`;
  }
  if (!main) return `Goal: launch the app from ${dir}\nProblem: package.json has no "main"\nLocation: ${pkg}\nNext Steps: run from taxonomy-editor/ of a checkout`;
  const file = resolve(dir, main);
  if (existsSync(file)) return null;
  return `Goal: launch the dev build of ${dir}\nProblem: ${file} (package.json "main") does not exist, so Electron would show an error dialog; this tree is not built\nLocation: ${dir}\nNext Steps: run \`npm run build:main\` in ${dir} (and \`npm run dev:vite\` for --dev), then retry`;
}

/** t/3194: --built loads the built renderer from disk, so both builds must be there. It can't tell an old build from a new one. */
export function unbuiltRendererProblem(dir = teDir) {
  const main = unbuiltProblem(dir);
  if (main) return main;
  const index = join(dir, 'dist', 'renderer', 'index.html');
  if (existsSync(index)) return null;
  return `Goal: launch the built app from ${dir}\nProblem: ${index} does not exist, so the window would be empty; the renderer is not built\nLocation: ${dir}\nNext Steps: run \`npm run build\` in ${dir}, then retry`;
}

/** t/3194 (Security, until t/3494): under --review-mode the popout windows still load http://localhost:<port> with the app's
 *  bridge, so --built refuses while anything at all listens there, on either loopback address. */
export async function portTakenProblem(port = 5173, hosts = ['127.0.0.1', '::1']) {
  const answers = (host) => new Promise((done) => {
    const socket = connect({ host, port });
    const end = (taken) => { socket.destroy(); done(taken); };
    socket.setTimeout(2000, () => end(true)); // no answer either way: not known to be free
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });
  if (!(await Promise.all(hosts.map(answers))).some(Boolean)) return null;
  return `Goal: launch the built app\nProblem: something is listening on port ${port}, and the app's popout windows would load it (t/3494)\nLocation: localhost:${port}\nNext Steps: stop that server if it is yours, or run when the port is free; never stop one you didn't start`;
}

/** Renderer files compared against the dev server. Vite's root is src/renderer, so `/App.tsx?raw` is that file. */
const DEV_FINGERPRINT_FILES = ['App.tsx', 'bridge/web-bridge.ts', 'hooks/useAuthStatus.ts'];

function httpGet(port, path, timeoutMs = 5000) {
  return new Promise((res, rej) => {
    const req = request({ host: 'localhost', port, path, timeout: timeoutMs }, (r) => {
      let body = '';
      r.setEncoding('utf8');
      r.on('data', (c) => { body += c; });
      r.on('end', () => res({ status: r.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error(`timed out after ${timeoutMs} ms`)));
    req.on('error', rej);
    req.end();
  });
}

/** t/1373: --dev loads http://localhost:<port> (hardcoded in the app). Whoever owns that port may serve ANOTHER tree
 *  (the PI's own Vite), so shots would silently show someone else's renderer. Refuse unless the server returns this
 *  tree's own renderer files byte for byte. Returns a problem text, or null when the port serves `dir`. */
export async function devServerProblem(dir = teDir, port = 5173, get = httpGet) {
  const rendererDir = join(dir, 'src', 'renderer');
  const files = DEV_FINGERPRINT_FILES.filter((f) => existsSync(join(rendererDir, f)));
  const where = `http://localhost:${port}`;
  const fix = `Next Steps: stop whatever owns port ${port}, run \`npm run dev:vite\` in ${dir}, then retry`;
  if (files.length === 0) return `Goal: check that ${where} serves ${dir}\nProblem: ${rendererDir} has none of ${DEV_FINGERPRINT_FILES.join(', ')} to compare\nLocation: ${rendererDir}\n${fix}`;
  for (const f of files) {
    let res;
    try { res = await get(port, `/${f}?raw`); } catch (err) {
      return `Goal: check that ${where} serves ${dir}\nProblem: nothing answered on ${where} (${err && err.message})\nLocation: ${where}\n${fix}`;
    }
    const m = /^export default (".*");?\s*$/s.exec(res.body ?? '');
    let served = null;
    if (res.status === 200 && m) { try { served = JSON.parse(m[1]); } catch { served = null; } }
    if (served === null || served !== readFileSync(join(rendererDir, f), 'utf8')) {
      return `Goal: check that ${where} serves ${dir}\nProblem: ${where}/${f} (HTTP ${res.status}) is not this tree's src/renderer/${f}; another tree's dev server, or something else, owns port ${port}\nLocation: ${where}\n${fix}`;
    }
  }
  return null;
}

/** Close the Electron this harness launched, whatever state it is in: app.close(), then (if that fails or hasn't
 *  finished within `graceMs`) kill its process tree by pid. Safe to call twice. Returns 'closed' or 'killed'. */
export async function closeLaunchedApp(app, { graceMs = 5000, kill = killTree } = {}) {
  let pid;
  try { pid = app.process?.()?.pid; } catch { pid = undefined; }
  const closed = Promise.resolve().then(() => app.close()).then(() => true, () => false);
  let timer;
  const grace = new Promise((res) => { timer = setTimeout(() => res(false), graceMs); });
  const ok = await Promise.race([closed, grace]);
  clearTimeout(timer);
  if (ok) return 'closed';
  if (pid) kill(pid);
  return 'killed';
}

function killTree(pid) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(pid, 'SIGKILL');
  } catch (err) {
    console.warn(`WARN capture: couldn't kill the launched app (pid ${pid}): ${err && err.message}`);
  }
}

function unbuiltPackProblem() {
  try { defaultExe(); return null; } catch (err) {
    return `Goal: launch the packed app\nProblem: ${err.message}\nLocation: ${join(teDir, 'release', 'win-unpacked')}\nNext Steps: run \`npm run pack\`, or pass --exe or --dev`;
  }
}

function defaultExe() {
  const dir = join(teDir, 'release', 'win-unpacked');
  const exe = existsSync(dir) ? readdirSync(dir).find((f) => f.endsWith('.exe') && !/uninstall/i.test(f)) : undefined;
  if (!exe) throw new Error(`No packed app in ${dir}. Run \`npm run pack\` first, or pass --exe or --dev.`);
  return join(dir, exe);
}

async function run({ args, out, dataRoot, sourcesRoot, timeoutMs, app: appInfo }) {
  // t/1373: refuse before anything is launched, so no Electron window can appear for an unlaunchable request.
  const preflight = args.built ? (unbuiltRendererProblem(appInfo.dir) ?? await portTakenProblem(appInfo.port))
    : args.dev ? (unbuiltProblem(appInfo.dir) ?? await devServerProblem(appInfo.dir, appInfo.port)) : (args.exe ? null : unbuiltPackProblem());
  if (preflight) { console.error(`capture: ${preflight}`); process.exit(2); }
  mkdirSync(out, { recursive: true });
  const { _electron: electron } = createRequire(join(teDir, 'package.json'))('@playwright/test');
  const scenario = (await import(pathToFileURL(resolve(args.scenario)).href)).default;
  const log = [];
  const note = (m) => { const line = `${new Date().toISOString()} ${m}`; log.push(line); console.log(m); };

  const userDataDir = mkdtempSync(join(tmpdir(), 'electron-capture-profile-'));
  const env = captureEnv(process.env, dataRoot, sourcesRoot);
  const appArgs = [`--user-data-dir=${userDataDir}`];
  // --built: the unpackaged app with --review-mode, which loads the built renderer instead of the dev server (src/main/main.ts).
  const fromTree = args.dev || args.built;
  const launch = fromTree
    ? { args: [appInfo.dir, ...(args.built ? ['--review-mode'] : []), ...appArgs], cwd: appInfo.dir, env }
    : { executablePath: args.exe ? resolve(args.exe) : defaultExe(), args: appArgs, env };
  note(`launching ${args.built ? 'built app (--review-mode)' : args.dev ? 'dev build' : launch.executablePath}; data root ${dataRoot}; profile ${userDataDir}; env ${Object.keys(env).length} allowlisted vars`);

  // t/3470: the run itself must not have given a made-up topic somewhere to be pushed, however it ends.
  const checkTopicAfter = () => {
    if (!args['made-up-topic']) return;
    const after = madeUpTopicProblem(dataRoot, [...protectedDataRoots(), ...protectedSourcesRoots()]);
    note(after ? `ERROR: after the run, ${after}` : 'after the run the topic still has no remote and no other repository');
    if (after) process.exitCode = 1;
    writeFileSync(join(out, 'harness.log'), log.join('\n') + '\n');
  };

  const app = await electron.launch({ ...launch, timeout: 120_000 });
  let win;
  // Every way out closes the app this harness launched: SIGINT/SIGTERM, the overall timeout, and the finally below.
  const bail = (why) => async () => { note(`${why}: closing the launched app`); await closeLaunchedApp(app); checkTopicAfter(); process.exit(1); };
  process.once('SIGINT', bail('SIGINT'));
  process.once('SIGTERM', bail('SIGTERM'));
  const timeout = setTimeout(bail(`timeout after ${timeoutMs} ms`), timeoutMs);
  try {
    const profile = await app.evaluate(({ app: a }) => a.getPath('userData'));
    if (real(profile) !== real(userDataDir)) throw new Error(`the app is using profile ${profile}, not the throwaway ${userDataDir}; stopping before the scenario`);
    win = await app.firstWindow({ timeout: 120_000 });
    await win.setViewportSize({ width: 1280, height: 860 });
    await win.waitForLoadState('domcontentloaded');

    /** Helpers handed to the scenario. All stubs act on this launched app only. */
    const h = {
      app, win, note,
      /** Make dialog.showOpenDialog return the given path(s) (test-time stub in main). */
      stubOpenDialog: (paths) => app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: p }); }, [].concat(paths)),
      /** Replace an ipcMain.handle channel with one that returns `value` (test-time stub in main). */
      overrideHandler: (channel, value) => app.evaluate(({ ipcMain }, [c, v]) => { ipcMain.removeHandler(c); ipcMain.handle(c, async () => v); }, [channel, value]),
      setTheme: (theme) => win.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme),
      setWidth: (width, height = 860) => win.setViewportSize({ width, height }),
      /** A fixed caption in the corner, so every shot says what it is. */
      label: (text) => win.evaluate((t) => {
        let l = document.getElementById('capture-label');
        if (!l) {
          l = document.createElement('div'); l.id = 'capture-label';
          Object.assign(l.style, { position: 'fixed', bottom: '6px', left: '6px', zIndex: '2147483647', font: '11px monospace', padding: '3px 6px', border: '1px dashed #888', background: 'rgba(255,255,200,0.95)', color: '#333', pointerEvents: 'none', maxWidth: 'calc(100vw - 12px)' });
          document.body.appendChild(l);
        }
        l.textContent = t;
      }, text),
      shot: async (name) => { await win.waitForTimeout(400); await win.screenshot({ path: join(out, `${name}.png`) }); note(`shot ${name}.png`); },
    };
    await scenario(h);
    note('scenario finished');
  } catch (err) {
    note(`ERROR: ${err && err.stack || err}`);
    if (win) await win.screenshot({ path: join(out, 'error.png') }).catch(() => {});
    process.exitCode = 1;
  } finally {
    writeFileSync(join(out, 'harness.log'), log.join('\n') + '\n');
    clearTimeout(timeout);
    await closeLaunchedApp(app);
    checkTopicAfter();
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch (err) {
      console.warn(`WARN capture: couldn't remove the throwaway profile ${userDataDir}: ${err && err.message}`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { await run(main()); process.exit(process.exitCode ?? 0); }
