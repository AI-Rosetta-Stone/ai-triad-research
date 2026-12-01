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

/**
 * Loads the key at boot. Resolves true when the opaque naming is on. Never throws. Not hosted: no session branches
 * exist, so nothing is read and the result is false without a WARN.
 */
export async function loadSessionBranchKey(
  env: NodeJS.ProcessEnv = process.env,
  readVault: BranchKeyVaultReader = readFromKeyVault,
): Promise<boolean> {
  key = null;
  warnedNoKey = false;
  if (!(env.CONTAINER_APP_NAME ?? '').trim()) return false;
  const vaultUrl = (env.AZURE_KEYVAULT_URL ?? '').trim();
  if (!vaultUrl) return noKey('AZURE_KEYVAULT_URL is not set');
  let value: string | null;
  try {
    value = await readVault(vaultUrl, SESSION_BRANCH_KEY_NAME);
  } catch (err) {
    log.security.warn({ secretName: SESSION_BRANCH_KEY_NAME, err: (err as Error).name }, 'WARN: Key Vault read of session-branch-key failed (t/910)');
    return noKey('Key Vault read failed', err);
  }
  if (value === null || value.trim() === '') return noKey('the secret does not exist in the vault');
  const bytes = decodeKey(value);
  if (bytes.length < SESSION_BRANCH_KEY_MIN_BYTES) return noKey(`the secret is shorter than ${SESSION_BRANCH_KEY_MIN_BYTES} bytes`);
  key = bytes;
  log.security.info({ secretName: SESSION_BRANCH_KEY_NAME }, 'session-branch-key loaded; hosted session branches use opaque names (t/910)');
  return true;
}

/** Test seam: install or clear a key directly. */
export function _setSessionBranchKeyForTest(k: Buffer | null): void {
  key = k;
  warnedNoKey = false;
}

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
 * The branch names to try for a user, in order: the opaque name first (when a key is loaded), then the legacy
 * name, so a session that started before the switch is still found. `legacySegment` is the caller's existing
 * sanitizeBranchName(userId). A NEW branch is always created under the first candidate.
 */
export function sessionBranchNameCandidates(prefix: string, storageUserId: string, legacySegment: string): string[] {
  const opaque = sessionBranchSegment(storageUserId);
  const legacy = prefix + legacySegment;
  return opaque ? [prefix + opaque, legacy] : [legacy];
}
