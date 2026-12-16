// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * behaviour_revision as one module (t/2377 design B v4, t/2388).
 *
 * Where the value comes from, in order:
 *   1. The generated file (`behaviourRevision.generated.ts`, written by `genBehaviourRevision.ts` at build time and baked into shipped JS). A SHIPPED artifact always has it, and its value is a plain 12 hex
 *      that CI computed on a clean checkout and the build stage re-checked from the bytes.
 *   2. Otherwise (a from-source run: vitest, a CLI tool, the dev server) the revision is computed from the declared source files at load: plain 12 hex for a tree equal to HEAD, `<12hex>+dirty` when any hashed
 *      file differs from HEAD, `<12hex>+nogit` when git cannot be used. The 12 hex is always the hash of the real working-tree bytes (LF-normalised), never a constant label.
 *   3. When neither works, the value is the literal 'unknown' and ONE loud WARN is printed naming the cause. There is no stub value that looks real. A shipped build cannot reach this branch: the generator
 *      exits non-zero on any failure, so no artifact is produced without a real value.
 * Only a plain 12-hex value counts toward the replication n (replicationGate, t/2389); +dirty, +nogit and 'unknown' never do.
 *
 * The computation lives in genBehaviourRevision.ts, which imports the TypeScript compiler: it is loaded lazily, only on the from-source path, so a shipped server (which has the generated file and no
 * compiler at run time) never loads it.
 */

import { REVISION_FORM } from './revisionForm.js';

export const UNKNOWN_REVISION = 'unknown';

export interface RevisionDeps {
  /** The generated constant. Rejects with a "module not found" error when the file does not exist. */
  loadGenerated: () => Promise<string>;
  /** Computes from the source tree (plain, +dirty or +nogit). May throw. */
  compute: () => Promise<string>;
  warn: (message: string) => void;
}

/** True for the error a missing module gives under node (ERR_MODULE_NOT_FOUND), vite-node and vitest ("Failed to load url", "Cannot find module"). */
export function isModuleMissing(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | null;
  if (err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'MODULE_NOT_FOUND') return true;
  return /Cannot find (?:module|package)|Failed to (?:load|resolve) (?:url|import)|does not exist/i.test(String(err?.message ?? ''));
}

export async function resolveRevision(deps: RevisionDeps): Promise<string> {
  try {
    const g = await deps.loadGenerated();
    if (typeof g === 'string' && REVISION_FORM.test(g)) return g;
    deps.warn(`behaviour_revision: the generated file holds ${JSON.stringify(g)}, which is not 12 hex (optionally +dirty or +nogit); recording '${UNKNOWN_REVISION}'`);
    return UNKNOWN_REVISION;
  } catch (e) {
    if (!isModuleMissing(e)) {
      deps.warn(`behaviour_revision: the generated file could not be loaded (${(e as Error).message}); recording '${UNKNOWN_REVISION}'`);
      return UNKNOWN_REVISION;
    }
  }
  try {
    const c = await deps.compute();
    if (typeof c === 'string' && REVISION_FORM.test(c)) return c;
    deps.warn(`behaviour_revision: the computation gave ${JSON.stringify(c)}, which is not 12 hex (optionally +dirty or +nogit); recording '${UNKNOWN_REVISION}'`);
  } catch (e) {
    deps.warn(`behaviour_revision: there is no generated file and computing it from the sources failed (${(e as Error).message}); recording '${UNKNOWN_REVISION}'`);
  }
  return UNKNOWN_REVISION;
}

export const BEHAVIOUR_REVISION: string = await resolveRevision({
  // @ts-ignore: the generated file is absent in a from-source tree (gitignored once t/2390 lands); a literal specifier lets tsc compile it into a build that has it.
  loadGenerated: async () => (await import('./behaviourRevision.generated.js')).BEHAVIOUR_REVISION as string,
  compute: async () => {
    const g = await import('./genBehaviourRevision.js');
    return g.computeRevisionResult({ files: (await import('./behaviourRevisionFiles.js')).getBehaviourFiles(), repoRoot: g.repoRootOfThisFile() }).revision;
  },
  warn: (m) => console.warn(`[behaviour-revision] WARN ${m}`),
});
