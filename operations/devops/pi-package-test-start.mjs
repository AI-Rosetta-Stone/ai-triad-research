// t/3857: the start check of pi-package-install.mjs. Copies the data to a folder of its own, starts the app on the copy, closes what it started,
// deletes the copy. The copy holds the PI's unpublished work, so where it goes and what may be deleted follow the Tech Lead's rules (t/3857#6).
// Windows only for the permission check and the process handling.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultProcInfo } from './heavy-lock.mjs';

/** The copies' parent, under %LOCALAPPDATA%: its own folder, NOT inside `AITriad` (the password database, recovery backups, task scripts). */
export const PARENT_NAME = 'AITriad-test-start';
export const MARKER = '.aitriad-test-start.json';
export const RUN_ID = /^run-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
const HERE = path.dirname(fileURLToPath(import.meta.url));
// SYSTEM, Administrators, CREATOR OWNER. Plus the current user.
const TRUSTED_SIDS = ['S-1-5-18', 'S-1-5-32-544', 'S-1-3-0'];

export const newRunId = (now = Date.now(), random = randomBytes(4).toString('hex')) => `run-${new Date(now).toISOString().replace(/\.\d+/, '').replace(/[-:]/g, '')}-${random}`;

export function testStartParent(env = process.env) {
  if (!env.LOCALAPPDATA || !path.isAbsolute(env.LOCALAPPDATA)) throw new Error('LOCALAPPDATA is not set, so there is no place for the data copy (never a temp or repo folder)');
  return path.join(env.LOCALAPPDATA, PARENT_NAME);
}

/** Who may open `dir`, as SIDs, and who we are. */
export function readAcl(dir, execFile = execFileSync) {
  const script = "$ErrorActionPreference='Stop'; $sid=[System.Security.Principal.SecurityIdentifier]; $a=Get-Acl -LiteralPath $env:ACL_DIR; " +
    "@{ me=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; allow=@($a.GetAccessRules($true,$true,$sid) | Where-Object { $_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Value }) } | ConvertTo-Json -Compress";
  return JSON.parse(String(execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: { ...process.env, ACL_DIR: dir }, timeout: 30000 })).trim());
}

/** Why the parent may not receive a copy, or null. */
export function parentProblem(parent, { acl = readAcl } = {}) {
  let st;
  try { st = fs.lstatSync(parent); } catch { return `${parent} could not be read`; }
  if (!st.isDirectory() || st.isSymbolicLink()) return `${parent} is not a real folder`;
  let got;
  try { got = acl(parent); } catch (err) { return `the permissions of ${parent} could not be read: ${String(err.message).split('\n')[0]}`; }
  const others = [got.allow].flat().filter((s) => s !== got.me && !TRUSTED_SIDS.includes(s));
  return others.length || !got.me ? `${parent} is open to others (${others.join(', ')})` : null;
}

/**
 * Deletes copies left by runs that are over. Only a real folder directly under the parent, named like a run id and holding the marker; its links are removed as links.
 * Returns { deleted, kept: [{ name, why }], failed: [{ name, why }] }.
 */
export function deleteLeftovers(parent, { procInfo = defaultProcInfo, rm = removeCopy } = {}) {
  const out = { deleted: [], kept: [], failed: [] };
  let names;
  try { names = fs.readdirSync(parent); } catch (err) { if (err.code === 'ENOENT') return out; throw err; }
  for (const name of names) {
    const dir = path.join(parent, name);
    const keep = (why) => out.kept.push({ name, why });
    if (!RUN_ID.test(name)) { keep('not a run folder'); continue; }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) { keep('not a real folder'); continue; }
    let mark;
    try { mark = JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')); } catch { keep('no marker'); continue; }
    const info = procInfo(mark.pid);
    if (info.alive && (!mark.startTime || !info.startTime || info.startTime === mark.startTime)) { keep('its run is still going'); continue; }
    try { rm(dir); out.deleted.push(name); } catch (err) { out.failed.push({ name, why: err.message }); }
  }
  return out;
}

/** Recursive delete. Node removes a link or junction itself and does not enter it. The marker goes last, so a half-deleted copy is still recognised next time. */
export function removeCopy(dir) {
  for (const name of fs.readdirSync(dir)) if (name !== MARKER) fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

const LEFT_OUT = new Set(['.git', '.worktrees', '.github', 'debates', 'claims', 'research-artifacts', 'users']);
export const KEPT_DEBATES = 5;
export const DEBATE_MAX_BYTES = 2 * 1024 * 1024;

/** Copies the data without links, repositories or the large folders, plus the five newest small debates. */
export function copyData(from, to) {
  const walk = (src, dst, top) => {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name === '.git' || (top && LEFT_OUT.has(e.name))) continue;
      const s = path.join(src, e.name); const d = path.join(dst, e.name);
      if (e.isDirectory()) walk(s, d, false); else if (e.isFile()) fs.copyFileSync(s, d);
    }
  };
  walk(from, to, true);
  const debates = path.join(from, 'debates');
  if (fs.existsSync(debates)) {
    fs.mkdirSync(path.join(to, 'debates'), { recursive: true });
    fs.readdirSync(debates, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => ({ name: e.name, st: fs.statSync(path.join(debates, e.name)) }))
      .filter((f) => f.st.size <= DEBATE_MAX_BYTES).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs).slice(0, KEPT_DEBATES)
      .forEach((f) => fs.copyFileSync(path.join(debates, f.name), path.join(to, 'debates', f.name)));
  }
}

/**
 * Makes a run folder, copies the data into it, calls `use({ data, sources })`, and deletes the folder whatever happens.
 * A copy that cannot be deleted is an error that carries its path, whatever `use` did.
 */
export async function withDataCopy({ parent, dataRoot, procInfo = defaultProcInfo, acl = readAcl, rm = removeCopy, runId = newRunId() }, use) {
  fs.mkdirSync(parent, { recursive: true });
  const bad = parentProblem(parent, { acl });
  if (bad) throw new Error(bad);
  const dir = path.join(parent, runId);
  fs.mkdirSync(dir);
  let result; let failure = null;
  try {
    fs.writeFileSync(path.join(dir, MARKER), JSON.stringify({ pid: process.pid, startTime: procInfo(process.pid).startTime }));
    const data = path.join(dir, 'data'); const sources = path.join(dir, 'sources');
    copyData(dataRoot, data);
    fs.mkdirSync(sources);
    result = await use({ data, sources });
  } catch (err) { failure = err; }
  try { rm(dir); } catch (err) {
    throw Object.assign(new Error(`THE DATA COPY COULD NOT BE DELETED: ${dir} holds the PI's unpublished work. ${err.message}${failure ? `; the run had also failed: ${failure.message}` : ''}`), { copyLeft: dir });
  }
  if (failure) throw failure;
  return result;
}

const listening = (port) => new Promise((resolve) => {
  const s = net.connect({ port, host: 'localhost' });
  const done = (v) => { s.destroy(); resolve(v); };
  s.once('connect', () => done(true)); s.once('error', () => done(false)); s.setTimeout(1000, () => done(false));
});

/** Loads the packages through their links, and the native modules under Electron's own Node. Throws with the output. */
export function smoke(root, execFile = execFileSync) {
  execFile(process.execPath, [path.join(HERE, 'pi-package-smoke.cjs'), root], { encoding: 'utf8', timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'] });
}

/**
 * Builds the app's main process, starts its page server, opens the app on a data copy with a throwaway profile (capture.mjs), and ends only the
 * processes it started. `outDir` takes the logs and the screenshot and must be outside every repository. Throws on any failure.
 */
export async function startCheck({ root, dataRoot, outDir, parent = testStartParent(), port = 5173 }) {
  const app = path.join(root, 'taxonomy-editor');
  fs.mkdirSync(outDir, { recursive: true });
  const log = (name, r) => fs.writeFileSync(path.join(outDir, name), `${r.stdout ?? ''}${r.stderr ?? ''}`);
  if (await listening(port)) throw new Error(`port ${port} is in use, so the app was not started`);
  const build = spawnSync('npm run build:main', { cwd: app, shell: true, encoding: 'utf8', timeout: 600000 });
  log('build-main.log', build);
  if (build.status !== 0) throw new Error(`build:main failed (${path.join(outDir, 'build-main.log')})`);
  await withDataCopy({ parent, dataRoot }, async ({ data, sources }) => {
    const out = fs.openSync(path.join(outDir, 'page-server.log'), 'w');
    const server = spawn(process.execPath, [path.join(app, 'node_modules', 'vite', 'bin', 'vite.js')], { cwd: app, stdio: ['ignore', out, out] });
    try {
      for (let i = 0; i < 60 && !(await listening(port)); i += 1) await new Promise((r) => setTimeout(r, 1000));
      if (!(await listening(port))) throw new Error('the page server did not start');
      const shot = spawnSync(process.execPath, [path.join('scripts', 'electron-capture', 'capture.mjs'), '--dev', '--scenario', path.join(HERE, 'pi-package-start-scenario.mjs'),
        '--out', path.join(outDir, 'app'), '--data-root', data, '--sources-root', sources, '--timeout-ms', '120000'], { cwd: app, encoding: 'utf8', timeout: 180000 });
      log('app-start.log', shot);
      if (shot.status !== 0) throw new Error(`the app did not start (${path.join(outDir, 'app-start.log')})`);
    } finally {
      // Only the tree under the process started here.
      if (server.exitCode === null) spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      fs.closeSync(out);
    }
  });
}
