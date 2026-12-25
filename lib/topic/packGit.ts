// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3335: the only way the desktop app (and, t/3369, the debate library) runs git in a topic folder. A folder that arrives with its own .git/ can make git run programs,
// so it is checked against lib/topic/pack-git-policy.json (t/3156) BEFORE any git command runs in it, and every git call takes the
// policy's arguments, the overrides for the user's filter/diff/merge drivers, and an environment without GIT_* variables or secrets.
// How to read the policy: operations/devops/pack-git-policy.md. The PowerShell reader is RSPackGit.ps1; both run the same cases.
// Nothing here changes a topic's settings: a folder is refused, never fixed. No Electron import: unit-testable.

import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ActionableError } from '../debate/errors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import policy from './pack-git-policy.json' with { type: 'json' };

export type PackGitReason = (typeof policy.reasons)[number];

export type PackGitCheck =
  | { verdict: 'allow'; overrides: string[] }
  /** `key` is a git setting, `path` a file inside the topic folder. Both are the folder author's text: clean them before showing. */
  | { verdict: 'refuse'; reason: PackGitReason; key?: string; path?: string };

type Refusal = Extract<PackGitCheck, { verdict: 'refuse' }>;
export interface GitRun { code: number; stdout: string; stderr: string }

/** The folders of a topic that may not be links: a write through one would land outside the topic (t/3174). */
const TEMPLATE_FOLDERS = ['sources', 'setup', 'taxonomy', 'summaries', 'conflicts', 'debates', 'personas', 'camps', 'wording'];
const SECRET_NAME = /(API_?KEY|_KEY$|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i;
const GIT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const { layout, config } = policy;

const refuse = (reason: PackGitReason, at: { key?: string; path?: string } = {}): Refusal => ({ verdict: 'refuse', reason, ...at });

/** What is at `file`, the link itself when it is one; null when nothing is. */
function entryAt(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false }) ?? null;
  } catch (err) {
    // A file where a folder should be: Linux answers ENOTDIR, Windows 'not there'. Nothing is at `file` either way.
    if ((err as NodeJS.ErrnoException).code !== 'ENOTDIR') throw err;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'packGit', level: 'warn', message: `A file stands where a folder is expected on the way to '${file}'` });
    return null;
  }
}
const isLink = (file: string): boolean => entryAt(file)?.isSymbolicLink() ?? false;

// ── Running git ──

/** git's full path from PATH. Node on Windows would look in the working folder first, so a topic holding a git.exe could run it. */
function findGit(env: NodeJS.ProcessEnv): string {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  const found = (env.PATH ?? env.Path ?? '').split(path.delimiter)
    .filter((dir) => path.isAbsolute(dir))
    .map((dir) => path.join(dir, name))
    .find((file) => fs.existsSync(file));
  if (found) return path.resolve(found); // a PATH entry with no drive letter would otherwise resolve against the topic's drive
  throw new ActionableError({ goal: 'Run git', problem: 'git was not found on this machine.', location: 'lib/topic/packGit.ts', nextSteps: ['Install git, then restart the app.'] });
}

/** No GIT_* variable and no key, token or password the app holds reaches git. */
export function gitEnvironment(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(inherited).filter(([name]) => !/^GIT_/i.test(name) && !SECRET_NAME.test(name));
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: '0' };
}

let emptyDir: string | null = null;
/** An empty folder this process owns: the hooks path of every git call, and the working folder of the config reads. */
function emptyFolder(): string {
  if (!emptyDir || !fs.existsSync(emptyDir) || fs.readdirSync(emptyDir).length > 0) emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitriad-empty-'));
  return emptyDir;
}

/** git could not be started, did not finish in time, or said more than the app reads. */
function notRun(err: Error & { code?: unknown; killed?: boolean }): ActionableError {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'packGit', level: 'error', message: 'git did not run to the end in a topic folder',
    error: { name: err.name, message: err.message, stack: err.stack },
  });
  let problem = 'git could not be started.';
  if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') problem = 'git printed more than the app can read.';
  else if (err.killed) problem = `git did not finish within ${GIT_TIMEOUT_MS / 1000} seconds.`;
  return new ActionableError({
    goal: 'Run git in a topic folder', problem, location: 'lib/topic/packGit.ts',
    nextSteps: ['Check that git runs on this computer, then try again.'], code: 'GitFailed', innerError: err,
  });
}

/** Runs git. A non-zero exit is an answer; anything that stops git from finishing is thrown as an ActionableError. */
function git(args: string[], cwd: string, inherited: NodeJS.ProcessEnv): Promise<GitRun> {
  const env = gitEnvironment(inherited);
  const program = findGit(env);
  return new Promise((resolve, reject) => {
    try {
      const child = execFile(program, args, { cwd, env, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
        if (!err) resolve({ code: 0, stdout, stderr });
        else if (typeof err.code === 'number') resolve({ code: err.code, stdout, stderr });
        else reject(notRun(err));
      });
      child.stdin?.end();
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'packGit', level: 'error', message: 'git could not be started' });
      reject(notRun(err as Error)); // some start failures are thrown at once rather than passed to the callback
    }
  });
}

/** The arguments every git call in the topic starts with. */
function packArguments(pack: string, overrides: string[]): string[] {
  const empty = emptyFolder();
  return [...policy.git.args.map((a) => a.replace('{pack}', () => pack).replace('{emptyDir}', () => empty)), ...overrides.flatMap((o) => ['-c', o])];
}

// ── 1. Layout ──

/** True when a line of an attribute file selects a filter, diff or merge program. */
function selectsProgram(file: string): boolean {
  return fs.readFileSync(file, 'utf-8').split(/\r\n|\r|\n/)
    .filter((line) => !/^\s*(#|$)/.test(line))
    .some((line) => line.trim().split(/\s+/).some((token) => layout.forbiddenAttributes.some((a) => token.toLowerCase().startsWith(`${a}=`))));
}

function holdsSomething(file: string): boolean {
  const entry = entryAt(file);
  return entry !== null && (!entry.isDirectory() || fs.readdirSync(file).length > 0);
}

function checkLayout(pack: string): Refusal | null {
  const at = (relative: string): string => path.join(pack, relative);
  const gitDir = entryAt(at(layout.gitDirectory));
  if (!gitDir) return refuse('git_missing', { path: layout.gitDirectory });
  const linked = layout.mustNotBeLink.find((p) => isLink(at(p)));
  if (linked) return refuse('link', { path: linked });
  if (!gitDir.isDirectory()) return refuse('git_not_directory', { path: layout.gitDirectory });
  const forbidden = layout.forbidden.find((p) => entryAt(at(p))) ?? layout.mustBeEmptyIfPresent.find((p) => holdsSomething(at(p)));
  if (forbidden) return refuse('forbidden_file', { path: forbidden });
  const attributes = layout.attributeFiles.find((p) => entryAt(at(p))?.isFile() && selectsProgram(at(p)));
  return attributes ? refuse('attribute', { path: attributes }) : null;
}

// ── 2. Config ──

interface Setting { key: string; value: string | null }

/** `section.variable`, or `section.*.variable` with its subsection. git already lowers section and variable. */
function shapeOf(key: string): { name: string; sub: string | null } {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  if (first < 0) return { name: key.toLowerCase(), sub: null };
  const section = key.slice(0, first).toLowerCase();
  const variable = key.slice(last + 1).toLowerCase();
  return first === last ? { name: `${section}.${variable}`, sub: null } : { name: `${section}.*.${variable}`, sub: key.slice(first + 1, last) };
}

/** The settings of the topic's own config files, read without acting on them; a refusal when git cannot list one. */
async function readSettings(pack: string, env: NodeJS.ProcessEnv): Promise<Setting[] | Refusal> {
  const settings: Setting[] = [];
  for (const file of config.files) {
    const full = path.join(pack, file);
    if (!entryAt(full)) continue;
    const run = await git(policy.git.readConfigArgs.map((a) => a.replace('{file}', () => full)), emptyFolder(), env);
    if (run.code !== 0) return refuse('config_unreadable', { path: file });
    for (const item of run.stdout.split('\0').filter(Boolean)) {
      const at = item.indexOf('\n');
      settings.push(at < 0 ? { key: item, value: null } : { key: item.slice(0, at), value: item.slice(at + 1) });
    }
  }
  return settings;
}

const hasControlCharacter = (value: string): boolean => [...value].some((c) => c < ' ' || c === '\x7f');

function valueAllowed(kind: string, value: string, remotes: ReadonlySet<string>): boolean {
  if (kind === 'listedRemoteOrDot') return value === '.' || remotes.has(value);
  return config.valueKinds.url.patterns.some((p) => new RegExp(p).test(value));
}

function checkSetting({ key, value }: Setting, remotes: ReadonlySet<string>): Refusal | null {
  const { name, sub } = shapeOf(key);
  if (name.startsWith('remote.*.') && sub?.startsWith('-')) return refuse('key', { key });
  if (config.overridden.includes(name)) return null;
  if (!config.allowed.includes(name)) return refuse('key', { key });
  const rules: Record<string, { kind: string }> = config.values;
  if (!Object.hasOwn(rules, name)) return null;
  const ok = value !== null && !hasControlCharacter(value) && valueAllowed(rules[name].kind, value, remotes);
  return ok ? null : refuse('value', { key });
}

function checkSettings(settings: Setting[]): Refusal | null {
  const remotes = new Set(settings.map((s) => shapeOf(s.key)).filter((s) => s.name === 'remote.*.url').map((s) => s.sub ?? ''));
  for (const setting of settings) {
    const refused = checkSetting(setting, remotes);
    if (refused) return refused;
  }
  return null;
}

// ── 3. Named drivers ──

/** The driver section a key of the effective config belongs to, or null. */
function driverSection(key: string): 'filter' | 'diff' | 'merge' | null {
  if (/^filter\..+\.[^.]+$/i.test(key)) return 'filter';
  if (/^diff\..+\.(command|textconv)$/i.test(key)) return 'diff';
  return /^merge\..+\.driver$/i.test(key) ? 'merge' : null;
}

/** The user's own git settings can define a program an attribute selects; switch every such driver off for this topic. */
async function driverOverrides(pack: string, env: NodeJS.ProcessEnv): Promise<PackGitCheck> {
  const listed = await git([...packArguments(pack, []), ...policy.git.drivers.listArgs], pack, env);
  if (listed.code !== 0) return refuse('config_unreadable');
  const drivers = new Map<string, string[]>();
  for (const key of listed.stdout.split('\0').filter(Boolean)) {
    if (key.toLowerCase().startsWith('includeif.onbranch:')) return refuse('branch_include', { key });
    const section = driverSection(key);
    if (!section) continue;
    const name = shapeOf(key).sub ?? '';
    if (name.includes('=')) return refuse('driver_name', { key });
    drivers.set(`${section}\0${name}`, policy.git.drivers[section].map((t) => t.replace('<n>', () => name)));
  }
  return { verdict: 'allow', overrides: [...drivers.values()].flat() };
}

// ── 4. The walk ──

/** One entry of the topic folder: the link entry itself is judged, and a link is never followed. */
function checkEntry(pack: string, full: string, entry: fs.Dirent): Refusal | null {
  const name = entry.name.toLowerCase();
  const relative = path.relative(pack, full).split(path.sep).join('/');
  if (entry.isSymbolicLink() && layout.mustNotBeLinkAnywhere.includes(name)) return refuse('link', { path: relative });
  if (layout.forbiddenAnywhere.includes(name)) return refuse('forbidden_file', { path: relative });
  const selects = entry.isFile() && layout.attributeFilesAnywhere.includes(name) && selectsProgram(full);
  return selects ? refuse('attribute', { path: relative }) : null;
}

/** Every folder is walked, other worktrees included: the policy allows skipping one, and does not require it. */
function walk(pack: string): Refusal | null {
  const folders = [pack];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (folder === pack && entry.name.toLowerCase() === layout.gitDirectory) continue;
      const full = path.join(folder, entry.name);
      const refused = checkEntry(pack, full, entry);
      if (refused) return refused;
      if (entry.isDirectory()) folders.push(full);
    }
  }
  return null;
}

// ── The check and the run ──

/** Checks a topic folder against the policy, in the policy's order. `env` is what git is run with, cleaned first. */
export async function checkPackGit(folder: string, env: NodeJS.ProcessEnv = process.env): Promise<PackGitCheck> {
  const pack = path.resolve(folder);
  const layoutRefusal = checkLayout(pack);
  if (layoutRefusal) return layoutRefusal;
  const settings = await readSettings(pack, env);
  if (!Array.isArray(settings)) return settings;
  const settingRefusal = checkSettings(settings);
  if (settingRefusal) return settingRefusal;
  const drivers = await driverOverrides(pack, env); // the first git command run against the folder
  if (drivers.verdict === 'refuse') return drivers;
  return walk(pack) ?? drivers;
}

/** The first template folder that is a link, `sources` itself included when it is the repository; or null. */
export function linkedPackFolder(folder: string): string | null {
  const pack = path.resolve(folder);
  if (path.basename(pack).toLowerCase() === 'sources' && isLink(pack)) return 'sources';
  return TEMPLATE_FOLDERS.find((name) => isLink(path.join(pack, name))) ?? null;
}

/** The whole check for opening a folder: no linked template folder AND the git policy. `checkPackGit` alone does not refuse a linked folder. */
export async function checkTopicFolder(folder: string, env: NodeJS.ProcessEnv = process.env): Promise<PackGitCheck> {
  const linked = linkedPackFolder(folder);
  return linked ? refuse('link', { path: linked }) : checkPackGit(folder, env);
}

/**
 * Settings the policy allows because the app's own calls override them, but which plain git (the terminal, PowerShell) would act
 * on: a hooks folder of the author's choosing, or a file monitor command (t/3344#5). Returns the first such key, or null.
 */
export async function plainGitSetting(folder: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const settings = await readSettings(path.resolve(folder), env);
  if (!Array.isArray(settings)) return settings.path ?? settings.reason;
  const found = settings.find(({ key, value }) => key.toLowerCase() === 'core.hookspath'
    || (key.toLowerCase() === 'core.fsmonitor' && value !== null && !/^(true|false)$/i.test(value)));
  return found?.key ?? null;
}

/** A key or path from the topic is its author's text: no control or format characters reach the screen. */
const shown = (text = ''): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '');

function refusedError(pack: string, check: Refusal): ActionableError {
  const what = check.key ? `git setting '${shown(check.key)}'` : `'${shown(check.path)}'`;
  getGlobalRecorder()?.record({ type: 'system.error', component: 'packGit', level: 'warn', message: `git refused in a topic folder (${check.reason}): ${what}` });
  return new ActionableError({
    goal: `Use git in the topic folder '${pack}'`,
    problem: `The folder was refused (${check.reason}): ${what} is not allowed.`,
    location: 'lib/topic/packGit.ts',
    nextSteps: [check.key ? `Remove or change that setting, then try again.` : `Remove that file or link, then try again.`],
    code: 'GitRefused',
  });
}

/** Checks the folder, then runs one git command in it. Checked again on every call: a folder can change between two. */
export async function runPackGit(folder: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<GitRun> {
  const pack = path.resolve(folder);
  const check = await checkTopicFolder(pack, env);
  if (check.verdict === 'refuse') throw refusedError(pack, check);
  return git([...packArguments(pack, check.overrides), ...args], pack, env);
}
