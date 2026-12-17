/**
 * Argument guards for the t/2150 title backfill CLI (TL review of #7292, p/50#380).
 * Kept apart from the CLI so a test can import them without running the CLI.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from './debateTitleBackfill.js';
import { ActionableError } from '../../../../lib/debate/errors.js';

/** The one total spend cap for D-162, across both stores. */
export const TOTAL_CAP_USD = 3;

function refuse(problem: string, nextSteps: string[]): never {
  throw new ActionableError({ goal: 'Backfill debate titles', problem, location: 'server/storage/debateTitleBackfillGuards.ts', nextSteps });
}

/** The cap in dollars. Never above TOTAL_CAP_USD; required for the desktop store (cap = 3 minus prod's actual spend). */
export function resolveCap(raw: string | undefined, store: string): number {
  if (raw === undefined) {
    if (store === 'desktop') refuse('--cap is required for --store desktop', ['Pass --cap = 3 minus the prod dry run\'s actual spend, so the total stays $3 across both stores']);
    return TOTAL_CAP_USD;
  }
  const cap = Number(raw);
  if (!Number.isFinite(cap) || cap <= 0) refuse(`--cap must be a positive number of dollars, got "${raw}"`, ['Pass a number such as --cap 3']);
  if (cap > TOTAL_CAP_USD) refuse(`--cap ${raw} is above the $${TOTAL_CAP_USD} total approved in D-162`, [`Pass --cap ${TOTAL_CAP_USD} or less`]);
  return cap;
}

/** apply: the hash named in the TL's go must equal both the frozen record's sha256 and the plan's planSha256. */
export function assertGoHash(expected: string, frozenSha256: string, planSha256: string): void {
  if (expected !== frozenSha256 || expected !== planSha256) refuse('--expect-sha256 does not equal the frozen record and the plan hash: the go was bound to a different plan', ['Use the sha256 named in the hash-bound go; nothing was written']);
}

/** --class: only long_topic or url_or_document; absent means both. */
export function resolveClassFilter(raw: string | undefined): 'long_topic' | 'url_or_document' | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'long_topic' || raw === 'url_or_document') return raw;
  return refuse(`--class must be long_topic or url_or_document, got "${raw}"`, ['Pass --class long_topic (D-163: the url/document group waits for the PI)']);
}

/** realpath of the deepest ancestor that exists, with the not-yet-created tail re-appended. */
export function realpathOfDeepestExisting(p: string): string {
  const tail: string[] = [];
  let cur = p;
  while (!fs.existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) return p;
    tail.unshift(path.basename(cur));
    cur = up;
  }
  return path.join(fs.realpathSync(cur), ...tail);
}

/** Owner-only (0700) on POSIX; Windows ignores the mode, so the folder inherits its parent's ACL (use a folder under the profile). */
export const PRIVATE_DIR_MODE = 0o700;

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * The plan holds private titles: refuse an out-dir under C:\tmp (world-modifiable scratch) or inside a git work tree.
 * `extraScratchRoots` is for tests; the OS temp dir is always refused too.
 */
export function assertPrivateOutDir(outDir: string, extraScratchRoots: string[] = []): string {
  // Platform-independent: a Windows-style C:\tmp path is refused on any OS (the CI runner is Linux).
  if (/^[a-z]:[\\/]tmp([\\/]|$)/i.test(outDir.trim())) refuse(`--out-dir ${outDir} is under C:\\tmp, a world-modifiable scratch directory; the plan holds private titles`, ['Use a private directory outside every repo and outside C:\\tmp, such as one under your own profile folder']);
  const abs = realpathOfDeepestExisting(path.resolve(outDir)); // a symlink or junction into scratch or a repo is followed before the checks
  // Each root is realpath'd like the out-dir (a short 8.3 TEMP on Windows, /var -> /private/var on macOS), so a link into it cannot slip through.
  const scratch = ['C:\\tmp', '/tmp', os.tmpdir(), ...extraScratchRoots].map(r => realpathOfDeepestExisting(path.resolve(r)));
  const lower = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
  for (const root of scratch) {
    if (isInside(lower(abs), lower(root))) refuse(`--out-dir ${abs} is under ${root}, a world-modifiable scratch directory; the plan holds private titles`, ['Use a private directory outside every repo and outside C:\\tmp, such as one under your own profile folder']);
  }
  // Walk up from the first existing ancestor looking for a .git entry (a directory, or a file in a linked worktree).
  let dir = abs;
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) refuse(`--out-dir ${abs} is inside a git work tree (${dir}); the plan holds private titles that must never be committed`, ['Use a directory outside every repo']);
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  assertOwnerOnlyMode(abs);
  assertUnderProfileOnWindows(abs);
  return abs;
}

/** POSIX: an existing out-dir must not be readable or writable by group or other (Security p/52#205 (2)). */
export function assertOwnerOnlyMode(abs: string, platform: string = process.platform): void {
  if (platform === 'win32' || !fs.existsSync(abs)) return;
  const mode = fs.statSync(abs).mode & 0o777;
  if ((mode & 0o077) !== 0) refuse(`--out-dir ${abs} has mode ${mode.toString(8)}: group or other can read it, and the plan holds private titles`, [`Run chmod 700 on it, or use a new directory`]);
}

/** Windows: keep the folder under the user's profile, so its inherited ACL is the user's (Security p/52#205 (3)). */
export function assertUnderProfileOnWindows(abs: string, platform: string = process.platform, home: string = os.homedir()): void {
  if (platform !== 'win32') return;
  const lower = (p: string): string => p.toLowerCase();
  if (!isInside(lower(abs), lower(realpathOfDeepestExisting(path.resolve(home))))) refuse(`--out-dir ${abs} is not under your profile folder (${home}); its access rules may admit other users`, ['Use a folder under your own profile folder']);
}

/** Every value of --exclude-key-sha256 (repeatable). A flag with no value, or a flag as its value, is refused: a silently dropped exclusion would be WRITTEN (Security p/93#439). */
export function parseExcludeKeys(argv: readonly string[]): string[] {
  const out: string[] = [];
  argv.forEach((a, i) => {
    if (a !== '--exclude-key-sha256') return;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) refuse('--exclude-key-sha256 needs a full key hash after it', ['Pass --exclude-key-sha256 <64-hex key hash> for each entry to leave out; nothing was written']);
    out.push(v);
  });
  return out;
}

/** `--only <64-hex key hash>` (repeatable): a canary's entries. Undefined when the flag is absent; a flag with no value stops the run (the apply core checks each is in the plan). */
export function parseOnlyKeys(argv: readonly string[]): string[] | undefined {
  const out: string[] = [];
  argv.forEach((a, i) => {
    if (a !== '--only') return;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) refuse('--only needs a full key hash after it', ['Pass --only <64-hex key hash> for each entry the canary writes; nothing was written.']);
    out.push(v);
  });
  return out.length === 0 ? undefined : out;
}

/** sha256 of the sorted, de-duplicated excluded key hashes joined by LF. The empty set hashes the empty string. The TL's go names this hash. */
export function excludeSetHash(excluded: readonly string[]): string {
  return sha256([...new Set(excluded)].sort().join('\n'));
}

/** apply: the exclusion set must be the one the go names (TL p/16#1109). Stated even when empty (the sha256 of the empty string). */
export function assertExcludeHash(expected: string, excluded: readonly string[]): void {
  const actual = excludeSetHash(excluded);
  if (expected !== actual) refuse(`--expect-exclude-sha256 does not equal the sha256 of the excluded keys given (${excluded.length} given): the go was bound to a different exclusion set`, ['Pass exactly the --exclude-key-sha256 values the go names, and their hash as --expect-exclude-sha256; nothing was written']);
}
