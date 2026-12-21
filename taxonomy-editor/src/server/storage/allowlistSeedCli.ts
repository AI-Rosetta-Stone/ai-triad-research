// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2429 (store 1, the admin allowlist): the operator's seed step of phase 1. It copies the allowlist FILE to the blob `site-state/admin-allowlist/current.json`
 * once, hash-bound, and prints one line. It never prints a user id or any content (counts and hashes only).
 *
 *   tsx src/server/storage/allowlistSeedCli.ts dry-run --file <path> [--with-blob]
 *       OK file-sha256=<h> entries=<n> blob-path=<name> [blob=absent | blob=present blob-sha256=<h> blob-etag=<e>]
 *   tsx src/server/storage/allowlistSeedCli.ts seed --file <path> --expect-sha256 <h> [--expect-blob-etag <e>]
 *       SEEDED file-sha256=<h> entries=<n> readback=identical
 *
 * Rules (TL p/50#574, Security reads this as text because it writes site state):
 *   - `seed` refuses without `--expect-sha256` equal to the file's hash now (the dry run's hash);
 *   - a blob that already exists stops the seed unless `--expect-blob-etag` names its CURRENT etag; the write is then If-Match on it, never forced
 *     (an absent blob is written If-None-Match: *);
 *   - the blob is read back after the write and its text must equal the file's, or the run fails (REFUSED readback);
 *   - the file must parse as the allowlist (`{ "entries": [...] }`).
 * Failures print one fixed word (`REFUSED <code>`), never a message: an fs or SDK message can hold a path or a name. Exit 0 on OK/SEEDED, 1 otherwise.
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { azureStatePortFromEnv, SITE_STATE_PREFIX, StateConflictError, type StateBlobPort } from './siteStatePort.js';
import { userContentContainer } from './userContentContainer.js';

export const ALLOWLIST_SEED_BLOB = `${SITE_STATE_PREFIX}admin-allowlist/current.json`;

export interface SeedDeps {
  readFile: (p: string) => string;
  /** The blob port, or null when no account is configured. */
  port: StateBlobPort | null;
}

const sha256 = (t: string): string => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

/** The entry count of an allowlist text, or null when it is not the allowlist shape. */
export function allowlistEntryCount(text: string): number | null {
  try {
    const data = JSON.parse(text) as { entries?: unknown };
    return data !== null && typeof data === 'object' && Array.isArray(data.entries) ? data.entries.length : null;
  } catch (err) { /* telemetry — silent by design: the fixed refusal `shape`; a parse message can quote content */ void err; return null; }
}

type Result = { line: string; code: 0 | 1 };
const refuse = (code: string): Result => ({ line: `REFUSED ${code}`, code: 1 });

function parseArgs(argv: readonly string[]): { cmd: string; opts: Map<string, string>; flags: Set<string> } | null {
  const [cmd, ...rest] = argv;
  if (cmd !== 'dry-run' && cmd !== 'seed') return null;
  const opts = new Map<string, string>(); const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--with-blob') { flags.add('with-blob'); continue; }
    if (!['--file', '--expect-sha256', '--expect-blob-etag'].includes(a) || i + 1 >= rest.length) return null;
    opts.set(a.slice(2), rest[++i]!);
  }
  return { cmd, opts, flags };
}

interface Loaded { text: string; entries: number; hash: string; head: string }

async function dryRun(l: Loaded, withBlob: boolean, port: StateBlobPort | null): Promise<Result> {
  if (!withBlob) return { line: `OK ${l.head} blob-path=${ALLOWLIST_SEED_BLOB}`, code: 0 };
  if (!port) return refuse('no-blob-storage');
  try {
    const b = await port.read(ALLOWLIST_SEED_BLOB);
    const blob = b === null ? 'blob=absent' : `blob=present blob-sha256=${sha256(b.text)} blob-etag=${b.etag}`;
    return { line: `OK ${l.head} blob-path=${ALLOWLIST_SEED_BLOB} ${blob}`, code: 0 };
  } catch (err) { /* telemetry — silent by design: fixed refusal `blob-read`; an SDK message can hold an account name */ void err; return refuse('blob-read'); }
}

/** The refusal for an existing blob (or null when the write may go ahead against `existing`). */
function existingRefusal(existing: { text: string; etag: string } | null, expectEtag: string | undefined): string | null {
  if (existing === null) return expectEtag === undefined ? null : 'etag-mismatch';
  if (expectEtag === undefined) return 'blob-exists';
  return existing.etag === expectEtag ? null : 'etag-mismatch';
}

async function seedBlob(l: Loaded, port: StateBlobPort, expectEtag: string | undefined): Promise<Result> {
  try {
    const existing = await port.read(ALLOWLIST_SEED_BLOB);
    if (existing !== null && existing.text === l.text && expectEtag === undefined) return { line: `SEEDED ${l.head} readback=identical already=yes`, code: 0 };
    const why = existingRefusal(existing, expectEtag);
    if (why) return refuse(why);
    await port.write(ALLOWLIST_SEED_BLOB, l.text, existing === null ? null : existing.etag);
    const back = await port.read(ALLOWLIST_SEED_BLOB);
    if (back === null || back.text !== l.text) return refuse('readback');
    return { line: `SEEDED ${l.head} readback=identical`, code: 0 };
  } catch (err) { /* telemetry — silent by design: fixed refusals; an SDK message can hold an account or blob name */
    return refuse(err instanceof StateConflictError ? 'conflict' : 'blob-write');
  }
}

/** The whole command. Never throws, never prints content. */
export async function runAllowlistSeed(argv: readonly string[], deps: SeedDeps): Promise<Result> {
  const args = parseArgs(argv);
  const file = args?.opts.get('file');
  if (!args || !file) return refuse('usage');
  let text: string;
  try { text = deps.readFile(file); } catch (err) { /* telemetry — silent by design: fixed refusal `unreadable`; an fs message holds a path */ void err; return refuse('unreadable'); }
  const entries = allowlistEntryCount(text);
  if (entries === null) return refuse('shape');
  const hash = sha256(text);
  const l: Loaded = { text, entries, hash, head: `file-sha256=${hash} entries=${entries}` };
  if (args.cmd === 'dry-run') return dryRun(l, args.flags.has('with-blob'), deps.port);
  const expect = args.opts.get('expect-sha256');
  if (!expect) return refuse('no-expect-sha256');
  if (expect.toLowerCase() !== hash) return refuse('hash-mismatch');
  if (!deps.port) return refuse('no-blob-storage');
  return seedBlob(l, deps.port, args.opts.get('expect-blob-etag'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const deps: SeedDeps = { readFile: (p) => fs.readFileSync(p, 'utf8'), port: azureStatePortFromEnv(env, userContentContainer(env)) };
  runAllowlistSeed(process.argv.slice(2), deps).then(r => { process.stdout.write(`${r.line}\n`); process.exitCode = r.code; }, () => { process.stdout.write('REFUSED internal\n'); process.exitCode = 1; });
}
