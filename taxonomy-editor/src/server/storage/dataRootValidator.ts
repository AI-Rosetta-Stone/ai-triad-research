// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3296 — fail loud on an unresolved/misprovisioned data root.
 * Checks that the 'taxonomy/' and 'dictionary/' sentinel dirs exist AND are
 * non-empty via the active storage backend. Throws ActionableError naming the
 * resolved dataRoot, how it was resolved, and the active STORAGE_MODE.
 *
 * In github-api mode, uses GitHubAPIBackend.listDirectoryStrict() (3-way
 * outcome: genuine-empty → exit; transient → retry 2×; no-creds → exit).
 * In filesystem mode, waits (bounded) until taxonomy/, dictionary/, entities.json and
 * organizations.json are all readable, because an Azure Files mount can attach before it is
 * readable (t/4760, below).
 *
 * Called at boot by server.ts in the background, after listen (ServerAPI wires the call site).
 * Re-exported from fileIO.ts barrel.
 */

import path from 'path';
import { resolveDataPath, loadDataConfig, getDataRoot, STORAGE_MODE, CACHE_DIR } from '../config.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getBackend, getTaxonomyDir } from './fileIO.js';
import fsp from 'fs/promises';
import type { SiteTopic } from '../../../../lib/topic/siteTopics.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';

/**
 * `readiness` is for the DEFAULT topic of an explicit list that names a `repo` (t/2875 step 8, TL p/50#605): with `derived: 'optional'` the AI sentinels are skipped and the
 * files the topic's manifest names are required instead, read through the process backend (which is where the default topic is served from). With no argument, or with
 * `derived: 'required'`, the check below is today's, unchanged.
 */
export async function validateDataRoot(readiness?: TopicReadinessContext): Promise<void> {
  const backend = getBackend();
  if (readiness?.derived === 'optional') return waitForManifestFiles(backend, topicContext(readiness));
  const sentinels = ['taxonomy', 'dictionary'] as const;

  const resolutionMethod = process.env.AI_TRIAD_DATA_ROOT
    ? 'AI_TRIAD_DATA_ROOT env var'
    : 'PROJECT_ROOT / .aitriad.json fallback';

  const hasStrict = typeof (backend as unknown as Record<string, unknown>).listDirectoryStrict === 'function';
  const strictFn = hasStrict
    ? (dir: string, opts?: { ref?: string }) =>
        (backend as unknown as { listDirectoryStrict(d: string, o?: { ref?: string }): Promise<string[]> })
          .listDirectoryStrict(dir, opts)
    : null;

  if (!strictFn) {
    await waitForData(() => missingSentinel(backend, true), resolutionMethod);
    return;
  }

  for (const sentinel of sentinels) {
    const dir = resolveDataPath(sentinel);

    {
      // github-api mode: retry up to 3 attempts for transient errors
      const delayMs = parseInt(process.env.VALIDATE_DATA_ROOT_RETRY_DELAY_MS ?? '1000', 10);
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const entries = await strictFn(dir, { ref: BASE_BRANCH_REF });
          if (entries.length === 0) {
            throw new ActionableError({
              goal: 'Serve taxonomy and dictionary data',
              problem: `Data root sentinel '${sentinel}/' is present but empty. dataRoot=${getDataRoot()} (resolved via: ${resolutionMethod}), STORAGE_MODE=${STORAGE_MODE}`,
              location: 'server/storage/dataRootValidator.ts → validateDataRoot',
              nextSteps: [
                'Verify the GitHub repository contains populated taxonomy/ and dictionary/ directories on the main branch',
                'Check that AI_TRIAD_DATA_ROOT points to the correct repository if set',
                'Ensure the data repository has been cloned/populated',
              ],
            });
          }
          lastErr = undefined;
          break;
        } catch (err) {
          if (err instanceof ActionableError) throw err; // config or genuine-empty — no retry
          lastErr = err;
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'file-io', level: 'warn',
            message: `validateDataRoot: transient GitHub API error on attempt ${attempt + 1}/3 for sentinel '${sentinel}/' — retrying (t/3296)`,
            data: { sentinel, attempt: attempt + 1, error: String(err) },
          });
          if (attempt < 2) {
            await new Promise<void>(r => setTimeout(r, delayMs * (attempt + 1)));
          }
        }
      }
      if (lastErr !== undefined) {
        throw new ActionableError({
          goal: 'Serve taxonomy and dictionary data',
          problem: `GitHub API is transiently unreachable after 3 attempts while validating sentinel '${sentinel}/'. dataRoot=${getDataRoot()}, STORAGE_MODE=${STORAGE_MODE}`,
          location: 'server/storage/dataRootValidator.ts → validateDataRoot',
          nextSteps: [
            'Check GitHub API status',
            'Verify GITHUB_APP_ID / GITHUB_PRIVATE_KEY / GITHUB_REPO are correct',
            'Retry startup once GitHub recovers',
          ],
        });
      }
    }
  }
  // github-api mode: the directory listing above can succeed while the curated files still read as
  // absent through readFileStrict on a fresh revision (t/4760#6: entities.json 404-shaped for 2+ min
  // on the 10-27 rollback). Wait for the files the smoke test reads, through the same read path.
  await waitForData(() => missingSentinel(backend, false), resolutionMethod);
}

// ── Wait until the data the app serves is actually readable (t/4760) ──
// A fresh revision can report its data root as present before the files it serves are readable:
// on hosted (github-api mode) the curated files read as absent through readFileStrict for minutes
// (t/4760#6); in filesystem mode an Azure Files mount can attach before it's readable, and
// listDirectory swallows ENOENT to [], so "not ready yet" and "genuinely empty" look the same. The
// only way to tell them apart is to wait. Validation runs in the background after the server is
// listening (server.ts), so /readyz reports 'warming' meanwhile and liveness is unaffected. The
// budget is provisional until r/40 has real ready times.
const MOUNT_WAIT_BUDGET_MS = 180_000;
const MOUNT_RETRY_DELAY_MS = 10_000;
const SENTINEL_DIRS = ['taxonomy', 'dictionary'] as const;
// What the deploy smoke test reads, and what the failed rollbacks returned absent. All live in the
// taxonomy directory (fileIO.readEntities / readOrganizations / readOrganizationEdges).
const SENTINEL_FILES = ['entities.json', 'organizations.json', 'organization_edges.json'] as const;

/** The same read fileIO's readFileMainStrict uses: readFileStrict where the backend has it (github-api
 *  throws a transient error instead of collapsing it to null), else a plain read pinned to main. */
function readSentinelFile(backend: Backend, filePath: string): Promise<string | null> {
  return backend.readFileStrict ? backend.readFileStrict(filePath) : backend.readFile(filePath, { ref: BASE_BRANCH_REF });
}

type Backend = ReturnType<typeof getBackend>;

function envMs(name: string, fallback: number): number {
  const v = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

interface MissingSentinel { name: string; err?: unknown }

/** The first sentinel that isn't readable yet (with the read error, if any), or null when all are.
 *  A read error counts as "not readable yet": the caller records it and decides whether to wait. */
async function missingSentinel(backend: Backend, checkDirs: boolean): Promise<MissingSentinel | null> {
  for (const dir of checkDirs ? SENTINEL_DIRS : []) {
    try {
      if ((await backend.listDirectory(resolveDataPath(dir))).length === 0) return { name: `${dir}/` };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'data-root', level: 'warn',
        message: `validateDataRoot: listing '${dir}/' failed; treated as not-ready-yet (t/4760)`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { name: `${dir}/`, err };
    }
  }
  for (const file of SENTINEL_FILES) {
    try {
      const raw = await readSentinelFile(backend, path.join(getTaxonomyDir(), file));
      if (!raw || raw.trim().length === 0) return { name: file };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'data-root', level: 'warn',
        message: `validateDataRoot: reading '${file}' failed; treated as not-ready-yet (t/4760)`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { name: file, err };
    }
  }
  return null;
}

async function waitForData(
  findMissing: () => Promise<MissingSentinel | null>, resolutionMethod: string, giveUp: typeof filesystemMissingError = filesystemMissingError,
): Promise<void> {
  const budgetMs = envMs('DATA_ROOT_MOUNT_WAIT_MS', MOUNT_WAIT_BUDGET_MS);
  const delayMs = envMs('DATA_ROOT_MOUNT_RETRY_DELAY_MS', MOUNT_RETRY_DELAY_MS);
  const start = Date.now();
  for (let attempt = 1; ; attempt++) {
    const missing = await findMissing();
    const elapsedMs = Date.now() - start;
    if (missing === null) {
      // Logged every boot: r/40 reads this to set the budget from data (t/4091#57 item 2).
      log.server.info({ mountReadyMs: elapsedMs, attempts: attempt }, 'Data root readable (mount ready)');
      getGlobalRecorder()?.record({
        type: 'system.info', component: 'data-root', level: 'info',
        message: `validateDataRoot: data root readable after ${elapsedMs}ms (${attempt} attempt(s)) (t/4760)`,
        data: { mountReadyMs: elapsedMs, attempts: attempt },
      });
      return;
    }
    if (elapsedMs + delayMs > budgetMs) throw giveUp(missing, elapsedMs, attempt, resolutionMethod);
    if (attempt === 1) {
      log.server.warn({ missing: missing.name, err: missing.err === undefined ? undefined : String(missing.err), budgetMs },
        'Data root not readable yet; waiting (/readyz reports warming meanwhile)');
    }
    await new Promise<void>(r => setTimeout(r, delayMs));
  }
}

/** The manifest's files of the default topic (t/2875 step 8), read as the sentinel files are: relative to the data root, through the process backend, with the same wait. */
async function waitForManifestFiles(backend: Backend, ctx: TopicReadinessContext): Promise<void> {
  if (ctx.requiredFiles.length === 0) {
    throw new ActionableError({
      goal: "Check the default topic's data", problem: 'no manifest file is named, so nothing would be checked', location: 'server/storage/dataRootValidator.ts → waitForManifestFiles',
      nextSteps: ["Build the context from the topic's manifest (buildTopicReadinessContext)."],
    });
  }
  const resolutionMethod = process.env.AI_TRIAD_DATA_ROOT ? 'AI_TRIAD_DATA_ROOT env var' : 'PROJECT_ROOT / .aitriad.json fallback';
  await waitForData(() => missingManifestFile(backend, ctx.requiredFiles), resolutionMethod, manifestFileMissingError);
}

async function missingManifestFile(backend: Backend, files: readonly string[]): Promise<MissingSentinel | null> {
  for (const rel of files) {
    try {
      const raw = await readSentinelFile(backend, resolveDataPath(rel));
      if (!raw || raw.trim().length === 0) return { name: rel };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'data-root', level: 'warn',
        message: `validateDataRoot: reading '${rel}' failed; treated as not-ready-yet (t/2875)`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { name: rel, err };
    }
  }
  return null;
}

function manifestFileMissingError(missing: MissingSentinel, waitedMs: number, attempts: number, resolutionMethod: string): ActionableError {
  return new ActionableError({
    goal: "Serve the default topic's data",
    problem: `File '${missing.name}' named by the default topic's manifest is missing or empty after waiting ${Math.round(waitedMs / 1000)}s (${attempts} attempt(s)). dataRoot=${getDataRoot()} (resolved via: ${resolutionMethod}), STORAGE_MODE=${STORAGE_MODE}`,
    innerError: missing.err,
    location: 'server/storage/dataRootValidator.ts → validateDataRoot',
    nextSteps: [
      "Check that the repository the default topic is read from (GITHUB_REPO, at GITHUB_BRANCH) holds the pack at its root: topic.json, each camp's file and the situations file",
      'If it is just slow, raise DATA_ROOT_MOUNT_WAIT_MS',
    ],
  });
}

function filesystemMissingError(missing: MissingSentinel, waitedMs: number, attempts: number, resolutionMethod: string): ActionableError {
  return new ActionableError({
    goal: 'Serve taxonomy and dictionary data',
    problem: `Data root sentinel '${missing.name}' is missing or empty after waiting ${Math.round(waitedMs / 1000)}s (${attempts} attempt(s)). dataRoot=${getDataRoot()} (resolved via: ${resolutionMethod}), STORAGE_MODE=${STORAGE_MODE}`,
    innerError: missing.err,
    location: 'server/storage/dataRootValidator.ts → validateDataRoot',
    nextSteps: [
      'Verify the data repository is cloned at the expected path, or that the Azure Files mount is attached',
      'Set AI_TRIAD_DATA_ROOT to the correct absolute path',
      'Check that taxonomy/, dictionary/ and the taxonomy dir\'s entities.json, organizations.json and organization_edges.json exist (on github-api: on main)',
      'If the mount is just slow, raise DATA_ROOT_MOUNT_WAIT_MS (and record the measured mount-ready time on t/4760)',
    ],
  });
}

/**
 * t/4298/t/4299 — on github-api mode, CACHE_DIR must never equal or sit
 * inside AI_TRIAD_DATA_ROOT (or vice versa): any process that writes the
 * data root (reconcile_grounding.py --apply, the PS cmdlets, a mount shared
 * with staging) would otherwise silently change what the github-api disk
 * cache serves, with no check against GitHub at all.
 *
 * WARN-only for now (TL, t/4299#2): making this blocking is a separate T2
 * gate-promotion, done after >=1 green prod deploy has run with the WARN
 * live and shown the predicate never fires under real traffic. Point-of-use
 * note: THIS EXEMPTION LAPSES once that promotion lands — a WARN here must
 * not be treated as acceptable indefinitely.
 *
 * No-op on filesystem mode: that mode's CACHE_DIR == AI_TRIAD_DATA_ROOT
 * alignment is intentional (t/2061) and this check must never flag it.
 */
export function validateCacheDirDisjoint(): void {
  if (STORAGE_MODE !== 'github-api') return;
  const dataRoot = process.env.AI_TRIAD_DATA_ROOT;
  if (!dataRoot) return; // nothing to collide with

  const cacheDir = path.resolve(CACHE_DIR);
  const resolvedDataRoot = path.resolve(dataRoot);
  const relFromDataRoot = path.relative(resolvedDataRoot, cacheDir);
  const cacheInsideDataRoot = relFromDataRoot === '' || (!relFromDataRoot.startsWith('..') && !path.isAbsolute(relFromDataRoot));
  const relFromCache = path.relative(cacheDir, resolvedDataRoot);
  const dataRootInsideCache = relFromCache === '' || (!relFromCache.startsWith('..') && !path.isAbsolute(relFromCache));

  if (!cacheInsideDataRoot && !dataRootInsideCache) return;

  const message = `github-api disk cache (CACHE_DIR=${cacheDir}) is not disjoint from the data root (AI_TRIAD_DATA_ROOT=${resolvedDataRoot}) — any data-root writer can change what this server serves with no check against GitHub (t/4298/t/4299)`;
  log.storage.warn({ cacheDir, dataRoot: resolvedDataRoot }, message);
  getGlobalRecorder()?.record({
    type: 'storage.fallback',
    component: 'storage',
    level: 'warn',
    message,
    data: { cacheDir, dataRoot: resolvedDataRoot },
  });
}

// ── t/2300 (Phase 6 D2): the same readiness check, bound to ONE topic's own data root ──

/**
 * Wait until ONE topic's data root is readable, then return; throw an ActionableError naming the topic and its root if it never is. The
 * check is `validateDataRoot`'s (sentinel dirs `taxonomy/` and `dictionary/` non-empty, the three curated files non-blank, the same wait
 * budget and the same env knobs DATA_ROOT_MOUNT_WAIT_MS / DATA_ROOT_MOUNT_RETRY_DELAY_MS), run over `topic.dataRoot` only: it reads no
 * other topic's root, uses none of the process-wide backend or data-root settings, and never exits the process. The default topic's
 * boot check stays `validateDataRoot` (unchanged); the readiness holder calls this for the other topics.
 *
 * A topic that names a `repo` (github-api) has no per-topic backend yet, so it is refused (fail closed) instead of being checked against
 * the wrong root. The curated files sit under `<root>/<taxonomy_dir of the data config>`, the layout every topic shares.
 */
/**
 * What one topic must have before it is ready (t/2300 slice 1b; Platform Architect t/2300#7, TL t/2418#5). The CALLER builds it from the topic's own loaded manifest, so this file
 * never reads the process-wide data config for a topic that passes one:
 *  - `taxonomyDir`: the topic's taxonomy directory, relative to its data root (the manifest's, never the process-wide `taxonomy_dir`);
 *  - `requiredFiles`: files relative to the data root that the manifest names (`topic.json`, each camp's taxonomy file, the situations file); always required, non-blank;
 *  - `derived`: `required` also needs today's derived data (`taxonomy/` and `dictionary/` non-empty; `entities.json`, `organizations.json`, `organization_edges.json` non-blank in
 *    `taxonomyDir`); `optional` skips all of it. The site entry's field of the same name (t/2420) says which.
 * With NO context the check is the AI pack's, byte for byte: the process-wide `taxonomy_dir`, no manifest files, `derived: 'required'`.
 */
export interface TopicReadinessContext {
  readonly taxonomyDir: string;
  readonly requiredFiles: readonly string[];
  readonly derived: 'required' | 'optional';
}

/** A relative path of plain segments only: no '..', '.', absolute path, backslash, colon, NUL or empty segment. A context that breaks this is refused before any read. */
function assertPlainRelative(rel: unknown, what: string): string {
  const bad = typeof rel !== 'string' || rel === '' || rel.startsWith('/') || /[\\:\0]/.test(rel) || rel.split('/').some(seg => seg === '' || seg === '.' || seg === '..');
  if (bad) {
    throw new ActionableError({
      goal: "Check a topic's data root",
      problem: `${what} is not a plain relative path (got ${typeof rel === 'string' ? JSON.stringify(rel.slice(0, 60)) : typeof rel})`,
      location: 'server/storage/dataRootValidator.ts → validateTopicDataRoot',
      nextSteps: ["Build the context from the topic's manifest: relative paths with plain segments only."],
    });
  }
  return rel as string;
}

function topicContext(ctx: TopicReadinessContext | undefined): TopicReadinessContext {
  if (ctx === undefined) return { taxonomyDir: loadDataConfig().taxonomy_dir, requiredFiles: [], derived: 'required' }; // the AI pack's check, unchanged (the process-wide value is trusted config, not validated here)
  assertPlainRelative(ctx.taxonomyDir, 'taxonomyDir');
  for (const f of ctx.requiredFiles) assertPlainRelative(f, 'a required file');
  if (ctx.derived !== 'required' && ctx.derived !== 'optional') assertPlainRelative('', 'derived (must be required or optional)');
  return ctx;
}

export async function validateTopicDataRoot(topic: SiteTopic, readiness?: TopicReadinessContext): Promise<void> {
  const ctx = topicContext(readiness);
  const where = 'server/storage/dataRootValidator.ts → validateTopicDataRoot';
  if (topic.repo !== undefined) {
    log.server.warn({ topicId: topic.id }, 'Topic data root not validated: a github-api topic has no per-topic backend yet (t/2300)');
    throw new ActionableError({
      goal: `Serve topic '${topic.id}'`,
      problem: `Topic '${topic.id}' names a repository (${topic.repo}); only filesystem topics can be validated today`,
      location: where,
      nextSteps: ['Give the topic a filesystem dataRoot, or wait for per-topic github-api storage (t/2161)'],
    });
  }
  let realRoot: string;
  try { realRoot = await fsp.realpath(topic.dataRoot); } catch (err) {
    log.server.warn({ topicId: topic.id, err: String(err) }, 'Topic data root cannot be resolved (t/2300)');
    throw new ActionableError({
      goal: `Serve topic '${topic.id}'`,
      problem: `Topic '${topic.id}' data root does not exist or cannot be resolved: ${topic.dataRoot}`,
      innerError: err,
      location: where,
      nextSteps: ['Check the topic list entry for this topic', 'Check that the data volume for this topic is attached'],
    });
  }
  const taxonomyDir = path.join(realRoot, ctx.taxonomyDir);
  const budgetMs = envMs('DATA_ROOT_MOUNT_WAIT_MS', MOUNT_WAIT_BUDGET_MS);
  const delayMs = envMs('DATA_ROOT_MOUNT_RETRY_DELAY_MS', MOUNT_RETRY_DELAY_MS);
  const start = Date.now();
  for (let attempt = 1; ; attempt++) {
    const missing = await missingTopicSentinel(realRoot, taxonomyDir, ctx);
    const elapsedMs = Date.now() - start;
    if (missing === null) {
      log.server.info({ topicId: topic.id, mountReadyMs: elapsedMs, attempts: attempt }, 'Topic data root readable (mount ready)');
      return;
    }
    if (elapsedMs + delayMs > budgetMs) {
      throw new ActionableError({
        goal: `Serve topic '${topic.id}'`,
        problem: `Topic '${topic.id}' data root sentinel '${missing.name}' is missing or empty after waiting ${Math.round(elapsedMs / 1000)}s (${attempt} attempt(s)). dataRoot=${topic.dataRoot}`,
        innerError: missing.err,
        location: where,
        nextSteps: [
          'Verify the data of this topic is present at its dataRoot, or that its mount is attached',
          "Check that the files the topic's manifest names exist, and (when its derived data is required) taxonomy/, dictionary/ and the entities.json, organizations.json and organization_edges.json",
          'If the mount is just slow, raise DATA_ROOT_MOUNT_WAIT_MS',
        ],
      });
    }
    if (attempt === 1) log.server.warn({ topicId: topic.id, missing: missing.name, budgetMs }, 'Topic data root not readable yet; waiting');
    await new Promise<void>(r => setTimeout(r, delayMs));
  }
}

async function missingTopicSentinel(root: string, taxonomyDir: string, ctx: TopicReadinessContext): Promise<MissingSentinel | null> {
  for (const rel of ctx.requiredFiles) { // what the topic's manifest names: always required, never skipped by `derived`
    try {
      const raw = await fsp.readFile(path.join(root, rel), 'utf8');
      if (raw.trim().length === 0) return { name: rel };
    } catch (err) { log.server.warn({ sentinel: rel, err: String(err) }, 'Topic required file not readable yet'); return { name: rel, err }; }
  }
  if (ctx.derived === 'optional') return null; // the derived data (dictionary, curated files) is not a sentinel for this topic
  for (const dir of SENTINEL_DIRS) {
    try {
      if ((await fsp.readdir(path.join(root, dir))).length === 0) return { name: `${dir}/` };
    } catch (err) { log.server.warn({ sentinel: dir, err: String(err) }, 'Topic sentinel dir not readable yet'); return { name: `${dir}/`, err }; }
  }
  for (const file of SENTINEL_FILES) {
    try {
      const raw = await fsp.readFile(path.join(taxonomyDir, file), 'utf8');
      if (raw.trim().length === 0) return { name: file };
    } catch (err) { log.server.warn({ sentinel: file, err: String(err) }, 'Topic sentinel file not readable yet'); return { name: file, err }; }
  }
  return null;
}
