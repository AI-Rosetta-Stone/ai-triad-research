// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/910 (from t/677 item 4): an opaque, deterministic name segment for a hosted user's session branch.
 *
 * Today a session branch is `BRANCH_PREFIX + sanitizeBranchName(userId)`, named after the principal (an email for
 * Google and Entra sign-ins) in the PUBLIC data repo. With a key loaded, the segment becomes
 * `s` + hex(HMAC-SHA256(key, storageUserId))[0:20]:
 * - deterministic, so the server still finds a user's branch by recomputing it (no map to store);
 * - keyed, because an unkeyed hash of an email can be confirmed by anyone who guesses the address.
 *
 * The key is the Key Vault secret `session-branch-key`, one per environment, created by Azure (this code never
 * creates it), read by name with the app's managed identity, the same way anon-session-hmac is. It must be STABLE:
 * rotating it renames every session branch, so a rotation needs a branch-rename plan first. It is deliberately not
 * anon-session-hmac or anything derived from it, because that secret rotates.
 *
 * NOT fail-closed, on purpose: without the key (not hosted, the secret not created yet, or a read failure)
 * `sessionBranchSegment` returns null and the caller keeps the legacy name, with a WARN once. That lets the code
 * ship before the PI's go on the secret, and turns the new naming on simply by creating the secret. During the
 * transition the caller looks up the new name first and the legacy name second (`sessionBranchNameCandidates`).
 *
 * The key and the storage id are never logged; only the derived segment may appear (it is what GitHub shows).
 */

import crypto from 'crypto';
import { log } from '../logger.js';

export const SESSION_BRANCH_KEY_NAME = 'session-branch-key';
/** The key must carry at least this many bytes (the same floor as anon-session-hmac). */
export const SESSION_BRANCH_KEY_MIN_BYTES = 32;
/** Hex characters of the HMAC kept in the branch name: 80 bits, ample against collisions among our users. */
export const SESSION_BRANCH_SEGMENT_HEX = 20;

/** Reads a named secret's value from Key Vault, or null when it does not exist. Injectable for tests. */
export type BranchKeyVaultReader = (vaultUrl: string, name: string) => Promise<string | null>;

const readFromKeyVault: BranchKeyVaultReader = async (vaultUrl, name) => {
  const { SecretClient } = await import('@azure/keyvault-secrets');
  const identity = await import('@azure/identity');
  const credential = process.env.NODE_ENV === 'production'
    ? new identity.ManagedIdentityCredential()
    : new identity.DefaultAzureCredential();
  try {
    const resp = await new SecretClient(vaultUrl, credential).getSecret(name);
    return resp?.value ?? null;
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 404) {
      log.security.warn({ secretName: name }, 'WARN: Key Vault has no session-branch-key; legacy session branch names stay in use (t/910)');
      return null;
    }
    throw err;
  }
};

let key: Buffer | null = null;
let warnedNoKey = false;

function decodeKey(value: string): Buffer {
  const trimmed = value.trim();
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed) && trimmed.length >= 43) {
    const b = Buffer.from(trimmed, 'base64');
    if (b.length >= SESSION_BRANCH_KEY_MIN_BYTES) return b;
  }
  return Buffer.from(trimmed, 'utf8');
}

function noKey(reason: string, err?: unknown): false {
  log.security.warn({ reason, secretName: SESSION_BRANCH_KEY_NAME, err: err ? (err as Error).name : undefined },
    'WARN: session-branch-key not loaded; hosted session branches keep their legacy (principal-derived) names (t/910)');
  return false;
}

/** SO p/298#32: the boot load retries a failed vault READ (not a missing secret) after these delays. */
export const SESSION_BRANCH_KEY_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000];
/** SO p/298#32: a replica without a key re-attempts the load at most this often (reloadSessionBranchKeyIfMissing). */
export const SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS = 60_000;

let lastEnv: NodeJS.ProcessEnv | null = null;
let lastReader: BranchKeyVaultReader = readFromKeyVault;
let lastAttemptAt = 0;

type Attempt = 'loaded' | 'absent' | 'read-failed' | 'skipped';

/** SO p/298#36: the vault read runs inside a create request when it is a reload, so it is bounded. A timeout counts as a
 *  failed read (retried at boot, re-attempted later by the reload), never as a missing secret. */
export const SESSION_BRANCH_KEY_READ_TIMEOUT_MS = 5_000;
let readTimeoutMs = SESSION_BRANCH_KEY_READ_TIMEOUT_MS;

class SessionBranchKeyReadTimeout extends Error {
  constructor() { super('Key Vault read of session-branch-key timed out'); this.name = 'SessionBranchKeyReadTimeout'; }
}

function readWithTimeout(readVault: BranchKeyVaultReader, vaultUrl: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SessionBranchKeyReadTimeout()), readTimeoutMs); });
  return Promise.race([readVault(vaultUrl, SESSION_BRANCH_KEY_NAME), timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

async function attemptLoad(env: NodeJS.ProcessEnv, readVault: BranchKeyVaultReader): Promise<Attempt> {
  if (!(env.CONTAINER_APP_NAME ?? '').trim()) return 'skipped';
  const vaultUrl = (env.AZURE_KEYVAULT_URL ?? '').trim();
  if (!vaultUrl) { noKey('AZURE_KEYVAULT_URL is not set'); return 'absent'; }
  let value: string | null;
  try {
    value = await readWithTimeout(readVault, vaultUrl);
  } catch (err) {
    log.security.warn({ secretName: SESSION_BRANCH_KEY_NAME, err: (err as Error).name }, 'WARN: Key Vault read of session-branch-key failed (t/910)');
    noKey('Key Vault read failed', err);
    return 'read-failed';
  }
  if (value === null || value.trim() === '') { noKey('the secret does not exist in the vault'); return 'absent'; }
  const bytes = decodeKey(value);
  if (bytes.length < SESSION_BRANCH_KEY_MIN_BYTES) { noKey(`the secret is shorter than ${SESSION_BRANCH_KEY_MIN_BYTES} bytes`); return 'absent'; }
  key = bytes;
  warnedNoKey = false;
  log.security.info({ secretName: SESSION_BRANCH_KEY_NAME }, 'session-branch-key loaded; hosted session branches use opaque names (t/910)');
  return 'loaded';
}

/**
 * Loads the key at boot. Resolves true when the opaque naming is on. Never throws. Not hosted: no session branches
 * exist, so nothing is read and the result is false without a WARN. A failed vault READ is retried after
 * SESSION_BRANCH_KEY_RETRY_DELAYS_MS (a transient error must not leave a replica on legacy names, SO p/298#32);
 * a missing or short secret is not retried here. Later recovery: reloadSessionBranchKeyIfMissing().
 */
export async function loadSessionBranchKey(
  env: NodeJS.ProcessEnv = process.env,
  readVault: BranchKeyVaultReader = readFromKeyVault,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<boolean> {
  key = null;
  warnedNoKey = false;
  lastEnv = env;
  lastReader = readVault;
  lastAttemptAt = Date.now();
  let result = await attemptLoad(env, readVault);
  for (const delay of SESSION_BRANCH_KEY_RETRY_DELAYS_MS) {
    if (result !== 'read-failed') break;
    await sleep(delay);
    lastAttemptAt = Date.now();
    result = await attemptLoad(env, readVault);
  }
  return result === 'loaded';
}

/**
 * SO p/298#32: a replica whose boot load failed re-attempts it, at most once per SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS.
 * The session-branch manager calls this before it would CREATE a branch. Resolves true when a key is loaded. Never
 * throws. Before any boot load, or when not hosted, it does nothing.
 */
let inflightReload: Promise<boolean> | null = null;

export async function reloadSessionBranchKeyIfMissing(now: number = Date.now()): Promise<boolean> {
  if (key) return true;
  // SO p/298#36: callers arriving while a reload is reading share that attempt, so none sees 'not due' and gets a
  // spurious refusal in the middle of one.
  if (inflightReload) return inflightReload;
  if (!lastEnv || now - lastAttemptAt < SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS) return false;
  lastAttemptAt = now;
  const env = lastEnv;
  const reader = lastReader;
  inflightReload = attemptLoad(env, reader).then((r) => r === 'loaded').finally(() => { inflightReload = null; });
  return inflightReload;
}

/** SO p/298#32: once the opaque naming is meant to be on (Bicep sets SESSION_BRANCH_KEY_REQUIRED=1 after Azure creates
 *  the secret), a replica without the key must not create principal-derived branches. */
export function sessionBranchKeyRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.SESSION_BRANCH_KEY_REQUIRED ?? '').trim() === '1';
}

/** Test seam: install or clear a key directly (also forgets the boot-load state used by the reload). */
export function _setSessionBranchKeyForTest(k: Buffer | null): void {
  key = k;
  warnedNoKey = false;
  lastEnv = null;
  lastAttemptAt = 0;
  inflightReload = null;
  readTimeoutMs = SESSION_BRANCH_KEY_READ_TIMEOUT_MS;
}

/** Test seam: a short read timeout. */
export function _setSessionBranchKeyReadTimeoutForTest(ms: number): void { readTimeoutMs = ms; }

/**
 * The opaque branch segment for a storage user id, or null when no key is loaded (the caller then keeps the legacy
 * segment). Starts with a letter and uses only [0-9a-f], so it is always a valid git ref segment.
 */
export function sessionBranchSegment(storageUserId: string): string | null {
  if (!key) {
    if (!warnedNoKey) {
      warnedNoKey = true;
      log.security.warn({ secretName: SESSION_BRANCH_KEY_NAME }, 'WARN: no session-branch-key; using the legacy principal-derived session branch name (t/910)');
    }
    return null;
  }
  const mac = crypto.createHmac('sha256', key).update(storageUserId, 'utf8').digest('hex');
  return `s${mac.slice(0, SESSION_BRANCH_SEGMENT_HEX)}`;
}

/**
 * The branch names to LOOK UP for a user, in order: the opaque name first (when a key is loaded), then the legacy
 * name, so a session that started before the switch is still found. `legacySegment` is the caller's existing
 * sanitizeBranchName(userId). Finding an existing legacy branch stays allowed even in key-required mode. To CREATE a
 * branch, use sessionBranchCreatableName().
 */
export function sessionBranchNameCandidates(prefix: string, storageUserId: string, legacySegment: string): string[] {
  const opaque = sessionBranchSegment(storageUserId);
  const legacy = prefix + legacySegment;
  return opaque ? [prefix + opaque, legacy] : [legacy];
}

/**
 * The name to CREATE a new branch under: the opaque name when a key is loaded; otherwise the legacy name, unless the
 * naming is required (sessionBranchKeyRequired), in which case null: the caller must refuse to create (a retryable
 * 503 with a WARN) rather than publish a principal-derived branch name (SO p/298#32). Call
 * reloadSessionBranchKeyIfMissing() first so a replica recovers from a transient boot failure.
 */
export function sessionBranchCreatableName(
  prefix: string, storageUserId: string, legacySegment: string, env: NodeJS.ProcessEnv = process.env,
): string | null {
  const opaque = sessionBranchSegment(storageUserId);
  if (opaque) return prefix + opaque;
  if (sessionBranchKeyRequired(env)) {
    log.security.warn({ secretName: SESSION_BRANCH_KEY_NAME },
      'WARN: session-branch-key is required but not loaded; refusing to create a principal-derived session branch (t/910, SO p/298#32)');
    return null;
  }
  return prefix + legacySegment;
}
