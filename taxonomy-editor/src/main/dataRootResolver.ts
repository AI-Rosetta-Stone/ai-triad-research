// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Data-root resolution with a worktree fallback (t/1610, TL t/1596#2; the same rule as the pre-push hook's
// resolve_worktree_data_root, t/1556). .aitriad.json's data_root is relative ('../ai-triad-data') and
// resolves against PROJECT_ROOT, which inside a git worktree is the worktree, not the main checkout, so a
// desktop app started from a worktree looks for <repo>/.worktrees/ai-triad-data and fails at startup.
//
// Rule: AI_TRIAD_DATA_ROOT always wins and is never second-guessed. Otherwise the configured root is used
// when it has taxonomy/. Only when it has not, and the app runs from a worktree (a '.git' FILE pointing at
// <common>/worktrees/<name>), is the main checkout's data root tried, and the caller is told so it can WARN
// naming both paths. Never silent. A packaged app has no worktree and is left alone. No Electron import and no
// git process: the common dir is read from the worktree's own gitdir files, so this is unit-testable.

import fs from 'fs';
import path from 'path';

import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export interface DataRootFs {
  /** A directory with at least one entry. */
  isNonEmptyDir: (p: string) => boolean;
  /** File text, or null when absent or unreadable. */
  readText: (p: string) => string | null;
  /** 'dir' | 'file' | null (absent). */
  kindOf: (p: string) => 'dir' | 'file' | null;
}

export const nodeDataRootFs: DataRootFs = {
  isNonEmptyDir: (p) => {
    try { return fs.readdirSync(p).length > 0; } catch { /* telemetry — silent by design: absent or unreadable means "no data here"; the caller reports both paths */ return false; }
  },
  // existsSync / throwIfNoEntry keep "absent" an ordinary answer; any other read error throws to the caller.
  readText: (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null),
  kindOf: (p) => {
    const st = fs.statSync(p, { throwIfNoEntry: false });
    return st === undefined ? null : st.isDirectory() ? 'dir' : 'file';
  },
};

export interface DataRootInputs {
  env: string | undefined;
  /** .aitriad.json data_root (absolute or relative to projectRoot). */
  configDataRoot: string;
  projectRoot: string;
  isPackaged: boolean;
  fsx?: DataRootFs;
}

export interface DataRootResolution {
  dataRoot: string;
  /** Set when the worktree fallback was taken: the caller WARNs naming both. */
  fallback?: { configured: string; mainCheckout: string; reason: string };
  /** Set when the app is in a worktree and the main checkout's data root was tried but has no taxonomy/ either. */
  triedMainCheckout?: string;
  /** Set when a worktree's main checkout could not be found (why), so the error can say so. */
  worktreeNote?: string;
}

function absolute(p: string, base: string): string {
  return path.isAbsolute(p) ? p : path.resolve(base, p);
}

/** The main checkout of the worktree at `projectRoot`, or why it cannot be found. null = not a worktree. */
export function findMainCheckout(projectRoot: string, fsx: DataRootFs): { main: string } | { note: string } | null {
  const dotGit = path.join(projectRoot, '.git');
  if (fsx.kindOf(dotGit) !== 'file') return null; // a directory: the main checkout; absent: not a checkout
  const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(fsx.readText(dotGit) ?? '');
  if (!pointer) return { note: `${dotGit} does not say where its git dir is` };
  const gitDir = absolute(pointer[1], projectRoot);
  const commonRel = fsx.readText(path.join(gitDir, 'commondir'))?.trim();
  if (!commonRel) return { note: `${path.join(gitDir, 'commondir')} is missing, so the main checkout cannot be found` };
  const common = absolute(commonRel, gitDir);
  if (path.basename(common) !== '.git') return { note: `the common git dir (${common}) is not a '.git' folder, so the main checkout cannot be found` };
  return { main: path.dirname(common) };
}

function mainDataRoot(main: string, fsx: DataRootFs): string | { note: string } {
  let rel: string | undefined;
  try {
    rel = (JSON.parse(fsx.readText(path.join(main, '.aitriad.json')) ?? '{}') as { data_root?: string }).data_root;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'dataRootResolver', level: 'warn',
      message: `the main checkout's .aitriad.json (${main}) is not valid JSON; no worktree fallback`,
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    rel = undefined;
  }
  return rel ? absolute(rel, main) : { note: `the main checkout (${main}) has no readable .aitriad.json data_root` };
}

export function resolveDataRoot(i: DataRootInputs): DataRootResolution {
  const fsx = i.fsx ?? nodeDataRootFs;
  if (i.env) return { dataRoot: path.resolve(i.env) };
  const configured = absolute(i.configDataRoot, i.projectRoot);
  if (i.isPackaged || fsx.isNonEmptyDir(path.join(configured, 'taxonomy'))) return { dataRoot: configured };

  const found = findMainCheckout(i.projectRoot, fsx);
  if (found === null) return { dataRoot: configured };
  if ('note' in found) return { dataRoot: configured, worktreeNote: found.note };
  const candidate = mainDataRoot(found.main, fsx);
  if (typeof candidate !== 'string') return { dataRoot: configured, worktreeNote: candidate.note };
  if (!fsx.isNonEmptyDir(path.join(candidate, 'taxonomy'))) return { dataRoot: configured, triedMainCheckout: candidate };
  return {
    dataRoot: candidate,
    fallback: {
      configured,
      mainCheckout: candidate,
      reason: `the app runs from a git worktree (${i.projectRoot}), where the relative data_root "${i.configDataRoot}" resolves to a folder without taxonomy/`,
    },
  };
}

/** The one WARN for a taken fallback, naming both paths and the cause (never silent). */
export function logDataRootFallback(r: DataRootResolution): void {
  if (!r.fallback) return;
  const message = `Data root: using the main checkout's "${r.fallback.mainCheckout}" because ${r.fallback.reason}; the configured location was "${r.fallback.configured}". Set AI_TRIAD_DATA_ROOT to choose explicitly.`;
  console.warn(`[fileIO] WARN ${message}`);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'file-io', level: 'warn', message, error: { name: 'DataRootFallback', message } });
}

/** Extra words for the startup error from a worktree whose main checkout was tried too, or '' (t/1610). */
export function dataRootTrialNote(r: DataRootResolution): string {
  if (r.triedMainCheckout) return ` (the main checkout's data root "${r.triedMainCheckout}" has no taxonomy/ either)`;
  return r.worktreeNote ? ` (worktree: ${r.worktreeNote})` : '';
}

/** A cached resolver: the answer is recomputed only when the env or data_root changes, and the fallback WARN is
 *  logged once, when first taken. `reset()` drops the cache (setDataRootPath rewrote .aitriad.json). */
export function createDataRootResolver(inputs: () => Omit<DataRootInputs, 'fsx'>): (() => DataRootResolution) & { reset: () => void } {
  let cache: { key: string; value: DataRootResolution } | null = null;
  const get = (): DataRootResolution => {
    const i = inputs();
    const key = `${i.env ?? ''}|${i.configDataRoot}`;
    if (cache?.key === key) return cache.value;
    const value = resolveDataRoot(i);
    cache = { key, value };
    logDataRootFallback(value);
    return value;
  };
  return Object.assign(get, { reset: () => { cache = null; } });
}
