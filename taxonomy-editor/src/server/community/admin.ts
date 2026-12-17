// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { resolveDataPath } from '../config.js';
import { getStorageUserId, getStableId } from '../security/userContext.js';
import { log } from '../logger.js';

// ── Paths ──

function communityChatsDir(): string { return resolveDataPath('community/chats'); }
function communityDebatesDir(): string { return resolveDataPath('community/debates'); }
function communityOpedsDir(): string { return resolveDataPath('community/opeds'); }
function communityInquiriesDir(): string { return resolveDataPath('community/inquiries'); }
function submissionsDir(): string { return resolveDataPath('community/_submissions'); }
function removalsDir(): string { return resolveDataPath('community/_removals'); }
function editsDir(): string { return resolveDataPath('community/_edits'); }

// ── Admin (t/4328: SO C1-C3 conditions) ──

/** Get configured admin entries from env var (required — no defaults). Lowercased for matching.
 *  Silent: it runs on every quota check; the unset/bare warnings live in validateAdminEntries() at boot. */
export function getAdminUsers(): string[] {
  return (process.env.ADMIN_USERS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

/** An entry is idp-qualified (`github:<id>`, `aad:<tid>-<oid>`) iff it contains ':'. Bare entries never match (C1). */
function isQualifiedEntry(entry: string): boolean {
  return entry.includes(':');
}

/** True when `stableId` (already `<idp>:<id>`, see UserContext.stableId) exactly matches an
 *  idp-qualified ADMIN_USERS entry. For callers outside the per-request context (the terminal WS
 *  upgrade), which derive the stableId from the request headers. */
export function isAdminStableId(stableId: string | undefined): boolean {
  if (!stableId || !isQualifiedEntry(stableId)) return false; // undefined/unqualified stableId is never admin (C1)
  const sid = stableId.toLowerCase();
  return getAdminUsers().some(e => isQualifiedEntry(e) && e === sid);
}

function isCurrentPrincipalAdmin(): boolean {
  return isAdminStableId(getStableId());
}

/**
 * Admin check (t/4328, SO C1-C3). Matches only the current request's stableId against
 * idp-qualified ADMIN_USERS entries; bare entries never match.
 *
 * `userId` is accepted for the existing call sites (featureFlags, quotas, session, server.ts), which
 * all pass the current user's storageUserId. Admin status can only be established for the current
 * principal (a stableId exists only for the request's own identity), so any other userId — a third
 * party, or '_local' — is never admin. That fails closed rather than falling back to bare matching.
 */
export function isAdmin(userId?: string): boolean {
  if (userId !== undefined && (userId === '_local' || userId !== getStorageUserId())) return false;
  return isCurrentPrincipalAdmin();
}

/** Boot-time validation (C3): warn, with counts only and never the values, when ADMIN_USERS is unset,
 *  has bare entries that can never match, or has no idp-qualified entry at all. */
export function validateAdminEntries(entries: string[] = getAdminUsers()): void {
  if (entries.length === 0) {
    log.security.warn('ADMIN_USERS unset or empty — no admins configured (t/4328)');
    return;
  }
  const bare = entries.filter(e => !isQualifiedEntry(e)).length;
  if (bare > 0) log.security.warn({ bareEntries: bare }, 'ADMIN_USERS has bare entries with no idp: prefix — they never match (t/4328)');
  if (bare === entries.length) log.security.warn('ADMIN_USERS has no idp-qualified entries — no admins can match (t/4328)');
}
