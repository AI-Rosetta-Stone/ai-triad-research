// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2429 (phase 2 plan, TL ruling t/2429#50): the STAGING-ONLY proofs to run against real blob storage before any production phase 2. Run by exec in the staging
 * container; prints one line, never a user id, a file path or an SDK message. Security reads this file before the first run.
 *
 *   node dist/server/taxonomy-editor/src/server/storage/siteStateProbeCli.js probe
 *       OK absent-read=ok create=ok rewrite=ok stale-write=refused
 *     One new blob `site-state/_probe/<random>.json`, through the same port the stores use. No store blob and no file. The blob stays.
 *   node dist/server/taxonomy-editor/src/server/storage/siteStateProbeCli.js writes
 *     at phase 2:
 *       OK absent-compare=yes writes=3 dual-writes=3 identical=yes entries=0
 *     Only at phase 2 or 3, and only when the allowlist is empty. At phase 2 it reads the store first (with no file, that is the both-absent compare the server runs; `not-absent` when a file is
 *     already there; a failed compare stops with `REFUSED absent-compare` and nothing written), then adds one fake entry through the real allowlist store, adds it again, removes it.
 *   the same command at phase 3 (t/2429#125 term 6):
 *       OK writes=3 reached-blob=yes file-write-errors=0 mismatches=0 identical=yes entries=0
 *     The same three writes, blob first. Refused before anything is written when either copy has entries or the two differ (`not-empty`, `differs`).
 *
 * Both refuse unless the user-content container is staging's (`REFUSED not-staging`). Exit 0 on OK, 1 otherwise.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { azureStatePortFromEnv, SITE_STATE_PREFIX, StateConflictError, type StateBlobPort } from './siteStatePort.js';
import { userContentContainer } from './userContentContainer.js';
import { wireSiteState } from './siteStateWiring.js';
import type { SiteStateStore } from './siteStateStore.js';
import { addEntry, removeEntry, getEntries, _resetAllowlistCache, ALLOWLIST_STORE_NAME } from './allowlistStore.js';
import { getStateRoot } from '../config.js';

export const STAGING_CONTAINER = 'staging-user-content';
export const PROBE_USER_ID = 'probe@example.invalid';

export interface ProbeDeps {
  env: NodeJS.ProcessEnv;
  /** The blob port, or null when no account is configured. */
  port: StateBlobPort | null;
}

type Result = { line: string; code: 0 | 1 };
const refuse = (code: string): Result => ({ line: `REFUSED ${code}`, code: 1 });

/** The two proofs of t/2429#7: an absent blob reads as absent, and a write against an old tag is refused and changes nothing. */
async function probe(port: StateBlobPort): Promise<Result> {
  const name = `${SITE_STATE_PREFIX}_probe/${crypto.randomUUID()}.json`;
  if ((await port.read(name)) !== null) return refuse('absent-read');
  await port.write(name, '"created"', null);
  const first = await port.read(name);
  if (first?.text !== '"created"') return refuse('create');
  await port.write(name, '"rewritten"', first.etag);
  try {
    await port.write(name, '"stale"', first.etag);
    return refuse('stale-write-accepted');
  } catch (err) { /* telemetry — silent by design: the refusal is the proof; any other error is reported as one fixed word */
    if (!(err instanceof StateConflictError)) return refuse('stale-write-error');
  }
  if ((await port.read(name))?.text !== '"rewritten"') return refuse('stale-write-changed');
  return { line: 'OK absent-read=ok create=ok rewrite=ok stale-write=refused', code: 0 };
}

const BLOB_NAME = `${SITE_STATE_PREFIX}${ALLOWLIST_STORE_NAME}/current.json`;
const probeEntry = () => ({ userId: PROBE_USER_ID, email: PROBE_USER_ID, addedAt: new Date().toISOString() });
const entryCount = (text: string): number => (JSON.parse(text) as { entries: unknown[] }).entries.length;

/** Why the phase 3 proof may not start, or null when both copies are empty and equal. */
function startRefusal(fileText: string | null, blobText: string | null): 'not-empty' | 'differs' | null {
  if ([fileText, blobText].some(t => t !== null && entryCount(t) !== 0)) return 'not-empty';
  return fileText === blobText ? null : 'differs';
}

function blobFirstResult(c: SiteStateStore['counters'], reached: boolean, identical: boolean, left: number): Result {
  const line = `writes=${c.writes} reached-blob=${reached ? 'yes' : 'no'} file-write-errors=${c.fileWriteErrors} mismatches=${c.mismatches} identical=${identical ? 'yes' : 'no'} entries=${left}`;
  const ok = c.writes === 3 && reached && c.fileWriteErrors === 0 && c.mismatches === 0 && identical && left === 0;
  return ok ? { line: `OK ${line}`, code: 0 } : { line: `REFUSED result ${line}`, code: 1 };
}

/** Phase 3 (t/2429#125 term 6): the blob is written first and served. Both copies must be empty and equal before anything is written; nothing here repairs a difference. */
async function writesBlobFirst(store: SiteStateStore, filePath: string, port: StateBlobPort): Promise<Result> {
  const fileText = (): string | null => (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null);
  const blobText = async (): Promise<string | null> => (await port.read(BLOB_NAME))?.text ?? null;
  const refusal = startRefusal(fileText(), await blobText());
  if (refusal) return refuse(refusal);
  _resetAllowlistCache();
  let reached = false;
  try {
    await addEntry(probeEntry());
    reached = String(await blobText()).includes(PROBE_USER_ID);
    await addEntry(probeEntry());
  } finally {
    await removeEntry(PROBE_USER_ID); // the fake entry never stays, even when a step failed
  }
  _resetAllowlistCache();
  const blob = await blobText();
  const left = (await getEntries()).length;
  return blobFirstResult(store.counters, reached, blob !== null && blob === fileText(), left);
}

/** Three writes through the store the server runs (add, add again, remove), then the file and the blob compared. Never run over a list that has entries. */
async function writes(env: NodeJS.ProcessEnv, port: StateBlobPort): Promise<Result> {
  const store = wireSiteState(env, port).store(ALLOWLIST_STORE_NAME);
  if (store.phase !== 2 && store.phase !== 3) return refuse('phase');
  _resetAllowlistCache();
  const filePath = path.join(getStateRoot(), 'admin', 'admin-allowlist.json');
  if (store.phase === 3) return writesBlobFirst(store, filePath, port);
  // A missing file is an empty list; `getEntries` also answers [] for an unreadable one, so the file is parsed here first.
  if (fs.existsSync(filePath) && (JSON.parse(fs.readFileSync(filePath, 'utf8')) as { entries: unknown[] }).entries.length !== 0) return refuse('not-empty');
  // t/2429#53: the both-absent compare through the store, before the writes make the file exist.
  const wasAbsent = !fs.existsSync(filePath);
  await getEntries();
  const { compares, mismatches } = store.counters;
  const absentCompare = !wasAbsent ? 'not-absent' : compares > 0 && mismatches === 0 ? 'yes' : 'no';
  // Quality, t/2429: a failed compare proof stops here, with nothing written.
  if (absentCompare === 'no') return refuse('absent-compare');
  _resetAllowlistCache();
  const entry = probeEntry();
  try {
    await addEntry(entry);
    await addEntry(entry);
  } finally {
    await removeEntry(PROBE_USER_ID); // the fake entry never stays, even when a step failed
  }
  _resetAllowlistCache();
  const left = (await getEntries()).length;
  const blob = await port.read(BLOB_NAME);
  const identical = blob !== null && blob.text === fs.readFileSync(filePath, 'utf8');
  const { dualWrites } = store.counters;
  const line = `absent-compare=${absentCompare} writes=3 dual-writes=${dualWrites} identical=${identical ? 'yes' : 'no'} entries=${left}`;
  return dualWrites === 3 && identical && left === 0 ? { line: `OK ${line}`, code: 0 } : { line: `REFUSED result ${line}`, code: 1 };
}

/** The whole command. Never throws, never prints content. */
export async function runSiteStateProbe(argv: readonly string[], deps: ProbeDeps): Promise<Result> {
  const [cmd, ...rest] = argv;
  if ((cmd !== 'probe' && cmd !== 'writes') || rest.length > 0) return refuse('usage');
  if (userContentContainer(deps.env) !== STAGING_CONTAINER) return refuse('not-staging');
  if (!deps.port) return refuse('no-blob-storage');
  try {
    return cmd === 'probe' ? await probe(deps.port) : await writes(deps.env, deps.port);
  } catch (err) { /* telemetry — silent by design: one fixed word; an fs or SDK message can hold a path or an account name */ void err; return refuse(`${cmd}-failed`); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  runSiteStateProbe(process.argv.slice(2), { env, port: azureStatePortFromEnv(env, userContentContainer(env)) })
    .then(r => { process.stdout.write(`${r.line}\n`); process.exitCode = r.code; }, () => { process.stdout.write('REFUSED internal\n'); process.exitCode = 1; });
}
