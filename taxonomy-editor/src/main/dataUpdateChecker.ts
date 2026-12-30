// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Checks the ai-triad-data git repo for available updates.
 * Only runs if connected to the internet and the data repo is a git repo.
 */

import { withEmbeddingsTurn } from './embeddingsQueue.js';
import { execFile } from 'child_process';
import { resolveDataPath } from './fileIO.js';
import { runPackGit, type GitRun } from '../../../lib/topic/packGit.js';
import { findUpdateBlockers, blockedMessage, shortList, folderChanges, rebaseInProgress, type DataGit } from './dataUpdatePrecheck.js';
import { planVectors, setAsideVectors, putBackVectors, writeVectors, localCopyPath, BACKUP_NAME, type Embed, type VectorPlan } from './dataUpdateVectors.js';
import { isChosenFolder } from './topicList.js';
import fs from 'fs';
import path from 'path';
import { net } from 'electron';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export interface DataUpdateStatus {
  available: boolean;
  behindCount: number;
  aheadCount: number;
  diverged: boolean;
  currentCommit: string;
  remoteCommit: string;
  error?: string;
}

async function runGit(args: string[], cwd: string): Promise<string> {
  return (await runGitWithStderr(args, cwd)).stdout;
}

/** An update rewrites files of tens of megabytes; a kill halfway through a rebase would leave the folder broken. */
const UPDATE_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Runs git and returns its exit code with the untrimmed output; throws only when git did not run to the end. */
function runGitExit(args: string[], cwd: string, timeout = UPDATE_TIMEOUT_MS): Promise<GitRun> {
  // t/3344: a folder opened through the topic switcher is checked before every call, and git is found by its full path.
  if (isChosenFolder(cwd)) return runPackGit(cwd, args);
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) resolve({ code: 0, stdout, stderr });
      else if (typeof err.code === 'number') resolve({ code: err.code, stdout, stderr });
      else reject(new Error(stderr || err.message));
    });
  });
}

/** Like runGit but also returns stderr (git reports some non-fatal failures there while exiting 0). */
async function runGitWithStderr(args: string[], cwd: string, timeout = 15_000): Promise<{ stdout: string; stderr: string }> {
  const { code, stdout, stderr } = await runGitExit(args, cwd, timeout);
  if (code !== 0) throw new Error(stderr || `git exited with ${code}`);
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

async function isOnline(): Promise<boolean> {
  try {
    const resp = await net.fetch('https://github.com', { method: 'HEAD' });
    return resp.ok || resp.status === 301 || resp.status === 302;
  } catch {
    /* telemetry — silent by design; returning false is the correct offline signal — caller surfaces { error: 'offline' } to the UI */
    return false;
  }
}

/**
 * In-flight check, shared by concurrent callers (t/576). Two overlapping
 * `git fetch origin` runs in the same repo race for the same ref lock
 * ("cannot lock ref 'refs/remotes/origin/...'"), so a call that arrives
 * while a check is running joins it instead of starting a second fetch.
 * Cleared once it settles, so the next call checks afresh.
 */
let inFlight: Promise<DataUpdateStatus> | null = null;

export function checkForDataUpdates(): Promise<DataUpdateStatus> {
  if (inFlight) return inFlight;
  const run = runDataUpdateCheck().finally(() => {
    if (inFlight === run) inFlight = null;
  });
  inFlight = run;
  return run;
}

async function runDataUpdateCheck(): Promise<DataUpdateStatus> {
  const dataRoot = resolveDataPath('.');
  const gitDir = path.join(dataRoot, '.git');

  const empty: DataUpdateStatus = { available: false, behindCount: 0, aheadCount: 0, diverged: false, currentCommit: '', remoteCommit: '' };

  // Not a git repo — nothing to check
  if (!fs.existsSync(gitDir)) {
    return { ...empty, error: 'Data directory is not a git repo' };
  }

  // Check connectivity
  const online = await isOnline();
  if (!online) {
    return { ...empty, error: 'offline' };
  }

  try {
    // Fetch latest from remote without merging
    await runGit(['fetch', 'origin', '--quiet'], dataRoot);

    // Get current and remote HEAD
    const currentCommit = await runGit(['rev-parse', 'HEAD'], dataRoot);
    const remoteCommit = await runGit(['rev-parse', 'origin/main'], dataRoot);

    if (currentCommit === remoteCommit) {
      return { ...empty, currentCommit, remoteCommit };
    }

    // Count commits ahead and behind using left-right rev-list
    const lrOutput = await runGit(['rev-list', '--left-right', '--count', 'HEAD...origin/main'], dataRoot);
    const [aheadStr, behindStr] = lrOutput.split(/\s+/);
    const aheadCount = parseInt(aheadStr, 10) || 0;
    const behindCount = parseInt(behindStr, 10) || 0;
    const diverged = aheadCount > 0 && behindCount > 0;

    return { available: behindCount > 0, behindCount, aheadCount, diverged, currentCommit, remoteCommit };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'data-update-checker',
      level: 'error',
      message: 'Operation failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[DataUpdateChecker] Error:', msg);
    return { ...empty, error: msg };
  }
}

export interface ChangedFileInfo {
  path: string;
  status: string; // 'M' | 'A' | 'D' | 'R' etc.
}

const IGNORED_PATH_PREFIXES = ['flight-recorder/', 'server-flight-recorder-'];

export async function getChangedFiles(): Promise<ChangedFileInfo[]> {
  const dataRoot = resolveDataPath('.');
  try {
    // Use merge-base for accurate diff when repos have diverged
    const mergeBase = await runGit(['merge-base', 'HEAD', 'origin/main'], dataRoot);
    const output = await runGit(['diff', '--name-status', `${mergeBase}..origin/main`], dataRoot);
    if (!output) return [];
    return output.split('\n').filter(Boolean).map(line => {
      const [status, ...pathParts] = line.split('\t');
      return { path: pathParts.join('\t'), status: status.charAt(0) };
    }).filter(f => !IGNORED_PATH_PREFIXES.some(p => f.path.startsWith(p)));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'data-update-checker',
      level: 'warn',
      message: 'getChangedFiles: git diff failed — returning empty file list (UI will show no pending changes)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return [];
  }
}

export async function getFileDiff(filePath: string): Promise<string> {
  const dataRoot = resolveDataPath('.');
  const safePath = filePath.replace(/[^\w./ -]/g, '');
  return runGit(['diff', 'HEAD..origin/main', '--', safePath], dataRoot);
}

/** The model is loaded only when an update actually has ideas to recalculate. */
const embed: Embed = async (items) => (await import('./embeddings.js')).embedItems(items);

/** embeddings.json as git names it, or null when it is not inside the data folder. */
function computedFile(dataRoot: string): string | null {
  // The same file updateNodeEmbeddings writes (lib/electron-shared/embeddingIO.ts).
  const written = path.join(resolveDataPath('taxonomy/Origin'), 'embeddings.json');
  const file = path.relative(dataRoot, written).split(path.sep).join('/');
  return file.startsWith('..') || path.isAbsolute(file) ? null : file;
}

/** `git rebase --autostash` exits 0 when the update works but putting the changes back conflicts. */
async function autostashConflict(dataRoot: string, stderr: string): Promise<string | null> {
  let unmerged: string[] = [];
  try {
    unmerged = (await runGit(['diff', '--name-only', '--diff-filter=U'], dataRoot)).split('\n').filter(Boolean);
  } catch (err) {
    // The update is already in: failing to list the files must not report it as failed. git's own message below still counts.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-update-checker', level: 'warn', message: 'data update applied, but conflicting files could not be listed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  if (unmerged.length === 0 && !/Applying autostash resulted in conflicts/i.test(stderr)) return null;
  console.warn(`[DataUpdateChecker] WARN autostash restore conflicted after pull: ${unmerged.length} unmerged file(s); local edits kept in stash@{0} (t/682)`);
  const files = unmerged.length > 0 ? ` Conflicted: ${unmerged.join(', ')}.` : '';
  return `Update downloaded, but your local edits conflict with it.${files} Your edits are saved in the git stash (stash@{0}, see \`git stash list\`). Resolve the conflicts before reloading.`;
}

/**
 * A rebase that failed or was stopped: end it, so git puts the set-aside changes back, then put the vectors back.
 * Returns what to tell the person when the folder could not be restored.
 */
async function undoRebase(dataRoot: string, git: DataGit, plan: VectorPlan | null): Promise<string | null> {
  let stuck: string | null = null;
  try {
    if (await rebaseInProgress(git, dataRoot)) await runGitWithStderr(['rebase', '--abort'], dataRoot, UPDATE_TIMEOUT_MS);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-update-checker', level: 'error', message: 'data update: could not end the half-done rebase', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    stuck = `The update stopped partway and could not be undone. In ${dataRoot}, run \`git rebase --abort\`.`;
  }
  if (plan) putBackVectors(dataRoot, plan);
  return stuck;
}

/** Runs the rebase. With a plan, embeddings.json is set aside first. A failure leaves the folder as it was. */
async function rebase(dataRoot: string, git: DataGit, upstream: string, plan: VectorPlan | null): Promise<{ stdout: string; stderr: string }> {
  try {
    if (plan) await setAsideVectors(git, dataRoot, upstream, plan);
    return await runGitWithStderr(['rebase', '--autostash', upstream], dataRoot, UPDATE_TIMEOUT_MS);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-update-checker', level: 'warn', message: 'data update failed during the rebase', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    const stuck = await undoRebase(dataRoot, git, plan);
    if (stuck) throw new Error(`${stuck} (${(err as Error).message})`, { cause: err });
    throw err;
  }
}

/** Writes the rebuilt vectors. The new data is already in, so a failure here is a warning, not a failed update. */
async function finishVectors(dataRoot: string, git: DataGit, upstream: string, plan: VectorPlan): Promise<{ staleNodeIds: string[]; warning?: string }> {
  try {
    return { staleNodeIds: await writeVectors(git, dataRoot, upstream, plan) };
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-update-checker', level: 'warn', message: 'data update applied, but the vectors could not be written', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.warn(`[DataUpdateChecker] WARN update applied, vectors not written: ${String(err)}`);
    const staleNodeIds = plan.ideas.map((i) => i.id);
    let copy: string;
    try {
      copy = await localCopyPath(git, dataRoot);
    } catch (pathErr) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'data-update-checker', level: 'warn', message: 'data update: git could not say where the local copy is; naming the usual place', error: { name: (pathErr as Error).name ?? 'Error', message: String(pathErr), stack: (pathErr as Error).stack } });
      copy = path.join(dataRoot, '.git', BACKUP_NAME);
    }
    const which = staleNodeIds.length > 0 ? ` for these ideas: ${shortList(staleNodeIds)}` : '';
    return { staleNodeIds, warning: `The update was applied, but search may be out of date${which}. A copy of the search file from before the update is at ${copy}.` };
  }
}

/** Rebases onto the checked commit, then reports conflicts (t/682) and writes the rebuilt vectors. */
async function rebaseOnto(dataRoot: string, git: DataGit, upstream: string, plan: VectorPlan | null): Promise<PullResult> {
  const run = await rebase(dataRoot, git, upstream, plan);
  // Second guard (t/682): never report success, and so never reload, over conflict markers. Looked for first.
  const conflicted = await autostashConflict(dataRoot, run.stderr);
  const { staleNodeIds, warning } = plan ? await finishVectors(dataRoot, git, upstream, plan) : { staleNodeIds: [], warning: undefined };
  if (conflicted) return { success: false, message: [conflicted, warning].filter(Boolean).join(' ') };
  return {
    success: true,
    message: warning ?? (run.stdout || 'Up to date'),
    ...(warning ? { warning } : {}),
    ...(staleNodeIds.length > 0 ? { staleNodeIds } : {}),
  };
}

/**
 * t/3595: fetch, check, then rebase onto exactly what was checked. A change that cannot be combined stops here,
 * before anything in the folder moves.
 */
async function applyUpdate(dataRoot: string): Promise<PullResult> {
  // t/682 (t/651): never commit local changes. The old `git add -A` + electron-auto commit
  // swept user content (debates, chats, op-eds, feedback, analytics) into the public data
  // repo's history. Now tracked edits are stashed around the update (--autostash) and put back,
  // and untracked files are never staged at all; git leaves them in place.
  const status = await runGit(['status', '--porcelain'], dataRoot);
  const lines = status ? status.split('\n').filter(Boolean) : [];
  const untracked = lines.filter(l => l.startsWith('??')).length;
  if (lines.length > 0) {
    console.warn(`[DataUpdateChecker] WARN pull with a dirty data root: ${untracked} untracked file(s) left unstaged and uncommitted; ${lines.length - untracked} tracked change(s) stashed around the pull and restored (t/682)`);
  }

  await runGitWithStderr(['fetch', '--quiet', 'origin', 'main'], dataRoot, UPDATE_TIMEOUT_MS);
  const upstream = await runGit(['rev-parse', 'origin/main'], dataRoot);
  const git: DataGit = (args) => runGitExit(args, dataRoot);
  // A rebase already stopped here is the person's own: starting ours would fail, and undoing it would drop theirs.
  if (await rebaseInProgress(git, dataRoot)) {
    return { success: false, message: `Nothing in your data folder was changed. A git rebase was left unfinished in ${dataRoot}. Finish or abort it with git, then update again.` };
  }
  const computed = computedFile(dataRoot);
  const checked = await folderChanges(git);
  const blockers = await findUpdateBlockers(git, upstream, computed);
  const blocked = blockedMessage(blockers);
  if (blocked) {
    getGlobalRecorder()?.record({ type: 'state.change', component: 'data-update-checker', level: 'warn', message: 'data update not applied: local changes do not combine', data: { clashes: blockers.clashes, inTheWay: blockers.inTheWay.length } });
    console.warn(`[DataUpdateChecker] WARN update not applied: ${blockers.clashes.length} clashing file(s), ${blockers.inTheWay.length} local file(s) in the way (t/3595)`);
    return { success: false, message: blocked };
  }
  const plan = blockers.rebuild && computed ? await planVectors(git, dataRoot, computed, upstream, blockers.resultTree, embed) : null;
  // The model takes seconds; anything saved meanwhile was not checked.
  if (await folderChanges(git) !== checked) {
    console.warn('[DataUpdateChecker] WARN update not applied: the data folder changed while it was being prepared (t/3595)');
    return { success: false, message: 'Nothing in your data folder was changed. A file was saved while the update was being prepared. Try again.' };
  }
  return rebaseOnto(dataRoot, git, upstream, plan);
}

export interface PullResult {
  success: boolean;
  message: string;
  /** Set when the update was applied but something after it failed; the screen shows it. */
  warning?: string;
  /** Ideas whose vectors are out of date after the update (t/3595). */
  staleNodeIds?: string[];
}

export async function pullDataUpdates(): Promise<PullResult> {
  const dataRoot = resolveDataPath('.');
  try {
    // Clear stale lock file left by a crashed git process
    const lockPath = path.join(dataRoot, '.git', 'index.lock');
    try {
      const st = fs.statSync(lockPath);
      if (Date.now() - st.mtimeMs > 5 * 60 * 1000) {
        fs.unlinkSync(lockPath);
        console.log('[DataUpdateChecker] Removed stale index.lock');
      }
    } catch { /* telemetry — silent by design;  doesn't exist — normal */ }

    return await withEmbeddingsTurn(() => applyUpdate(dataRoot)); // t/3709: no embeddings write during the update
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'data-update-checker',
      level: 'error',
      message: 'Operation failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, message: msg };
  }
}
