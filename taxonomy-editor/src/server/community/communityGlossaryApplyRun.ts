// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1639 step 2 (t/1607): the CLI's apply and rollback runs, as functions so they are testable (the CLI file runs main on import).
 * The loop itself is Debate Engine's (lib/debate/communityGlossaryApply.ts); this wires it to one backend:
 *   - runApply: a FRESH plan (planCommunityGlossary) in the same run, then applyGlossaries with the server deps. Dry-run writes nothing.
 *   - runRollback: rollbackApplied over the records an apply saved.
 * Files that can carry stored bytes (the prior-bytes directory, the records file) must be OUTSIDE every git repo. Output is counts and
 * community ids only: no original_id, and no error text (a storage error can carry a blob name; it stays in the records file).
 */

import fs from 'fs';
import path from 'path';
import type { StorageBackend } from '../storage/storageBackend.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import {
  applyGlossaries, rollbackApplied, type ApplyEntry, type ApplyRecord
} from '../../../../lib/debate/communityGlossaryApply.js';
import { log } from '../logger.js';
import { assertSafeId } from '../storage/fileIO.js';
import { planCommunityGlossary } from './communityGlossaryWrite.js';
import { buildGlossaryApplyDeps } from './communityGlossaryApplyDeps.js';

const LOCATION = 'communityGlossaryApplyRun';
const RECORDS_FILE = 'apply-records.json'; // Debate Engine's loop writes this name into the prior dir

/** True when `dir` or any parent holds a `.git`: a file there could end up committed. */
export function insideAGitRepo(dir: string): boolean {
  // Resolve symlinks on the deepest part that exists, so a link that points into a repo is caught.
  let real = path.resolve(dir);
  const tail: string[] = [];
  while (!fs.existsSync(real) && path.dirname(real) !== real) { tail.unshift(path.basename(real)); real = path.dirname(real); }
  let cur = path.join(fs.realpathSync(real), ...tail);
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) return true;
    const up = path.dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

function assertOutsideRepo(p: string, what: string): void {
  if (!insideAGitRepo(p)) return;
  throw new ActionableError({
    goal: `Use ${what} for the glossary apply`,
    problem: `${what} is inside a git repository; it holds stored debate bytes (original_id) and must not be committable`,
    location: LOCATION,
    nextSteps: ['Choose a path outside every repo, and delete the files after the run is verified'],
  });
}

/** Apply file: a JSON array of { id, transcriptSha, glossary, source }. Anything else is refused whole (no partial run). */
export function parseApplyFile(file: string): ApplyEntry[] {
  let parsed: unknown;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
    log.server.warn('glossary apply: the apply file is missing or not JSON'); // no path or error text: either can carry a name
    throw new ActionableError({ goal: 'Read the apply file', problem: 'The file is missing or not JSON', location: LOCATION, nextSteps: ['Pass --apply-file with a JSON array of { id, transcriptSha, glossary, source }'] });
  }
  const bad = (why: string): never => { throw new ActionableError({ goal: 'Read the apply file', problem: why, location: LOCATION, nextSteps: ['Each entry needs string id, transcriptSha, source and a glossary object'] }); };
  if (!Array.isArray(parsed)) return bad('The apply file is not a JSON array');
  const seen = new Set<string>();
  parsed.forEach((e: unknown, i) => {
    const o = e as Record<string, unknown> | null;
    if (!o || typeof o !== 'object') return bad(`Entry ${i} is not an object`);
    for (const k of ['id', 'transcriptSha', 'source']) if (typeof o[k] !== 'string' || o[k] === '') bad(`Entry ${i} has no string ${k}`);
    if (o.glossary === null || typeof o.glossary !== 'object') bad(`Entry ${i} has no glossary object`);
    if (seen.has(o.id as string)) bad(`Entry ${i} repeats an id`);
    seen.add(o.id as string);
  });
  return parsed as ApplyEntry[];
}

/** `stopped`: an apply stopped early. `failed`: a rollback left an item unrestored. `publicUnverified`: written items the public read did not show. */
export interface RunSummary { counts: Record<string, number>; ids: Record<string, string[]>; stopped?: boolean; failed?: boolean; publicUnverified?: number }

/** The CLI's exit code: 2 when an apply stopped, a written item is not shown by the public read, or a rollback left an item unrestored. */
export function exitCodeFor(s: RunSummary): 0 | 2 {
  return s.stopped || s.failed || (s.publicUnverified ?? 0) > 0 ? 2 : 0;
}

/** Rollback outcomes that mean an item was NOT put back (or not looked at): the run must exit non-zero. */
const ROLLBACK_FAILED = new Set(['restore_failed', 'not_attempted', 'read_failed']);

/** The storage account name an account URL points at: https://<account>.blob.core.windows.net -> <account>. */
export function accountNameOf(accountUrl: string): string {
  try { return new URL(accountUrl).hostname.split('.')[0].toLowerCase(); } catch { log.server.warn('glossary apply: --account-url is not a URL'); return ''; }
}

/**
 * apply and rollback write prod blobs: the operator must retype BOTH the account and the community container they mean, as
 * `--confirm <account>/<container>`. The account alone is not enough: staging and prod share one (DeployAzure, t/1607), so a wrong
 * --community-container would still pass an account-only confirm. `container` is the one the run will actually write to.
 */
export function assertConfirmed(accountUrl: string, container: string, confirm: string | undefined): void {
  const name = accountNameOf(accountUrl);
  if (name !== '' && container !== '' && confirm?.trim().toLowerCase() === `${name}/${container.toLowerCase()}`) return;
  throw new ActionableError({
    goal: 'Confirm the storage account and container for a glossary apply or rollback',
    problem: '--confirm is missing or is not <account>/<community container> for the --account-url and --community-container of this run; apply and rollback write production blobs',
    location: LOCATION,
    nextSteps: ['Re-run with --confirm <storage account>/<community container> (the container defaults to "community"), after checking it is the environment you have the go for'],
  });
}

function idsByOutcome(rows: { id: string; outcome: string }[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.outcome] ??= []).push(r.id);
  return out;
}

/** An earlier apply (or one that crashed before its first record; a *.preread.json may then be the only copy of the prior bytes) left files here: a new run would overwrite or mix with them. */
function priorDirHasLeftovers(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir).some(f => f === RECORDS_FILE || f.endsWith('.prior.json') || f.endsWith('.preread.json'));
}

const CONTAINER_FLAGS = ['user-content-container', 'community-container'];
const FLAGS: Record<string, { value: string[]; bool: string[] }> = {
  plan: { value: ['account-url', 'out', 'export-dir', 'ids-file', ...CONTAINER_FLAGS], bool: [] },
  apply: { value: ['account-url', 'apply-file', 'prior-dir', 'confirm', ...CONTAINER_FLAGS], bool: ['dry-run'] },
  rollback: { value: ['account-url', 'results', 'prior-dir', 'confirm', ...CONTAINER_FLAGS], bool: ['dry-run'] },
};

/**
 * Refuses any argument the mode does not know: a misspelled `--dry-run` would otherwise run a REAL apply or rollback (Second Opinion
 * p/259#48). Value flags take the next token; anything else (a typo, `-dry-run`, `--dry-run=true`, a stray word) is refused.
 */
export function assertKnownArgs(argv: string[]): void {
  const known = FLAGS[argv[2] ?? ''];
  if (!known) return; // the caller refuses an unknown mode
  const bad = (tok: string): never => { throw new ActionableError({
    goal: 'Run the community glossary backfill CLI',
    problem: `Unknown or malformed argument "${tok.slice(0, 40)}" for mode ${argv[2]}`,
    location: LOCATION,
    nextSteps: [`Allowed for ${argv[2]}: ${[...known.value.map(f => `--${f} <value>`), ...known.bool.map(f => `--${f}`)].join(', ')}`],
  }); };
  const seen = new Set<string>();
  for (let i = 3; i < argv.length; i++) {
    const t = argv[i];
    if (seen.has(t)) bad(t); // a repeated flag is ambiguous (the first one wins when read)
    seen.add(t);
    if (known.bool.some(f => t === `--${f}`)) continue;
    if (known.value.some(f => t === `--${f}`)) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) bad(t);
      i++;
      continue;
    }
    bad(t);
  }
}

export interface ApplyRunOptions { applyFile: string; priorDir: string; dryRun?: boolean; dir?: string; allowTempPriorDir?: boolean }

export async function runApply(backend: StorageBackend, opts: ApplyRunOptions): Promise<RunSummary> {
  assertOutsideRepo(opts.priorDir, 'the prior-bytes directory');
  const entries = parseApplyFile(opts.applyFile);
  if (!opts.dryRun && priorDirHasLeftovers(opts.priorDir)) {
    // A re-run would overwrite the records, so earlier written items would drop out of the rollback.
    throw new ActionableError({
      goal: 'Start a glossary apply',
      problem: 'The prior directory already holds apply-records.json or *.prior.json or *.preread.json files from an earlier or crashed apply',
      location: LOCATION,
      nextSteps: ['Use a new, empty prior directory for each apply (keep the old one until its rollback window has passed)'],
    });
  }
  const dir = opts.dir ?? 'community/debates';
  const plan = await planCommunityGlossary(backend, { dir }); // fresh, read-only, this run
  const deps = buildGlossaryApplyDeps(backend, { dir });
  const report = await applyGlossaries(entries, plan.items, deps, { priorDir: opts.priorDir, dryRun: opts.dryRun, allowTempPriorDir: opts.allowTempPriorDir });
  return { counts: report.counts, ids: idsByOutcome(report.records), stopped: report.stopped, publicUnverified: report.records.filter(r => r.publicVerified === false).length };
}

/** dryRun: reads only; per item would_restore | skipped_changed_since | skipped_missing | no_prior_file | read_failed. */
export interface RollbackRunOptions { resultsFile: string; priorDir: string; dir?: string; dryRun?: boolean }

export async function runRollback(backend: StorageBackend, opts: RollbackRunOptions): Promise<RunSummary> {
  assertOutsideRepo(opts.priorDir, 'the prior-bytes directory');
  assertOutsideRepo(opts.resultsFile, 'the results file');
  let records: ApplyRecord[];
  try { records = (JSON.parse(fs.readFileSync(opts.resultsFile, 'utf8')) as { records: ApplyRecord[] }).records; } catch {
    log.server.warn('glossary rollback: the results file is missing or not an apply-records file');
    throw new ActionableError({ goal: 'Read the apply results', problem: 'The results file is missing or not an apply-records file', location: LOCATION, nextSteps: ['Pass --results with the apply-records.json an apply wrote in its prior directory'] });
  }
  if (!Array.isArray(records)) {
    throw new ActionableError({ goal: 'Read the apply results', problem: 'The results file has no records array', location: LOCATION, nextSteps: ['Pass --results with the apply-records.json an apply wrote'] });
  }
  for (const r of records) assertSafeId(String(r?.id), 'record id'); // before any id builds a file path
  const deps = buildGlossaryApplyDeps(backend, { dir: opts.dir ?? 'community/debates' });
  const out = await rollbackApplied(records, deps, opts.priorDir, { dryRun: opts.dryRun });
  const counts: Record<string, number> = {};
  for (const r of out) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
  return { counts, ids: idsByOutcome(out), failed: out.some(r => ROLLBACK_FAILED.has(r.outcome)) };
}
