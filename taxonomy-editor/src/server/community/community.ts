// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import crypto from 'crypto';
import { resolveDataPath } from '../config.js';
import { getUserContentBackend, assertSafeId } from '../storage/fileIO.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { sanitizeUserText, withSanitizeBudget } from '../security/contentSanitizer.js';
import { stripSensitiveKeys as stripSensitiveKeysCore } from '../../../../lib/sanitize/stripSensitiveKeys.js';
import { getStorageUserId, isAnonymousUser, getStableId } from '../security/userContext.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import path from 'path';
import { getConfig } from '../runtimeConfig.js';
import { mintCommunityOpedShare, getCommunityOpedShareEntry, revokeCommunityOpedShare } from './communityOpedShares.js';
import { assertNotDuplicateSubmission, assertNotCommunityReshare, sourceIdOf } from './duplicateSubmission.js'; // t/2469: the re-share check is re-exported from there
import { communityPseudonym, communityItemOwnerKey, publicCommunityMetadata, keylessFallbackCount, warnIndexNotPersisted } from './submitterPseudonym.js';
import { projectArgumentNetwork, projectDebateExtraKey, projectTopic, projectRoundTitles, narrowTranscriptMetadata, CHAT_TITLE_KEYS, projectChatTitleValue, chatShortTitleFields, opEdListingTitleFields, applyRenameField } from './argumentNetworkProjection.js';
import { loadPublishedTaxonomyIds } from './publishedTaxonomyIds.js';
import { projectDebatePublicAdditions, projectDegradedMarker, applyDegradedMarker, warnDegradedApproval, PUBLIC_ADDITION_KEYS, type PublishedIds, type PublishedOrStored } from './debatePublicAdditions.js';
import { writePublicCommunityOpEd, deletePublicCommunityOpEd, type CommunityOpEdItem } from '../storage/communityOpedShareStore.js';
import { loadInquiryResult, listInquiryResults, saveInquiryResult, type InquiryResultSummary } from '../storage/inquiryResultStore.js';
import { deriveTruncation, type InquiryResult } from '../../../../lib/inquiry/index.js';
import { projectLeadImageForRead, attachPublishedLeadImage, removeCommunityLeadImages } from './communityLeadImage.js'; // t/2248
import { projectInquiryFields } from './inquiryProjection.js';
import { AppliedTagSchema, loadPovTagRegistry } from '../../../../lib/schema/povTags.js';
import type { OpEdCommunityEntry } from '../../../../lib/oped/types.js';
import { stripOpEdStagesForCommunity } from '../../../../lib/oped/communityStrip.js';
import { AI_POVERS } from '../../../../lib/debate/types.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { campsFromTranscript, type DebateCamp } from '../../../../lib/debate/debateCamps.js';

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

// ── Desktop Ask validation (t/4612, t/4744) ──

// A node ref is any object carrying a string `nodeId`. Every nodeId site in lib/inquiry/schema.ts
// (NodeRefSchema, SituationRefSchema) is an array element, so pruning removes array entries.
function isNodeRef(v: unknown): v is { nodeId: string } {
  return typeof v === 'object' && v !== null && typeof (v as { nodeId?: unknown }).nodeId === 'string';
}

/**
 * Every nodeId anywhere in `value` (B3). Generic rather than per-path, so a nodeId site added to
 * the schema later is still seen. Iterative, not recursive: the payload is client-supplied and its
 * passthrough objects (e.g. `grounding`) can nest arbitrarily, which would overflow a recursive walk.
 */
export function collectAllNodeIds(value: unknown): string[] {
  const ids = new Set<string>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null) continue;
    if (isNodeRef(v)) ids.add(v.nodeId);
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push(child);
  }
  return [...ids];
}

export type NodeRefPruneResult =
  | { ok: true; result: InquiryResult; droppedRefs: string[] }
  /** Every ref was unknown (route maps to 400), or an unknown ref sat outside an array and so
   *  could not be removed (fail closed rather than store it). */
  | { ok: false; reason: 'all_refs_unknown' | 'unprunable_ref'; droppedRefs: string[] };

/**
 * Remove every node ref whose nodeId isn't in `known` from a client-supplied result (B2, F1 D3).
 * Works on a copy; the input is untouched. Entries that merely contain refs (camp verdicts,
 * convergences) are kept with their `nodes` filtered: their text isn't a taxonomy claim.
 */
export function pruneUnknownNodeRefs(result: InquiryResult, known: ReadonlySet<string>): NodeRefPruneResult {
  const allIds = collectAllNodeIds(result);
  const droppedRefs = allIds.filter(id => !known.has(id));
  if (allIds.length > 0 && droppedRefs.length === allIds.length) {
    return { ok: false, reason: 'all_refs_unknown', droppedRefs };
  }
  if (droppedRefs.length === 0) return { ok: true, result: structuredClone(result), droppedRefs };

  // One WARN per payload, not per ref: a hostile payload can carry thousands of refs.
  log.server.warn({ count: droppedRefs.length, sample: droppedRefs.slice(0, 20) },
    'Desktop Ask: pruning unknown nodeIds (F1 D3)');

  const pruned = structuredClone(result);
  const stack: unknown[] = [pruned];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null) continue;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) {
        const item: unknown = v[i];
        if (isNodeRef(item) && !known.has(item.nodeId)) v.splice(i, 1);
      }
    }
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push(child);
  }

  // Defence in depth: an unknown ref that wasn't an array element survived. Don't store it.
  if (collectAllNodeIds(pruned).some(id => !known.has(id))) {
    return { ok: false, reason: 'unprunable_ref', droppedRefs };
  }
  return { ok: true, result: pruned, droppedRefs };
}

// ── Listing index (t/726) ──
//
// Community chats/debates are append-only shared data on `main`. Listing them by
// reading every file (1 listDirectory + N readFile) cost ~51 GitHub API calls /
// 10-15s for 50 items on a cold cache. Instead each directory keeps a sibling
// `_index.json` holding the lean metadata each listing returns; reads serve from
// it (1 read) and a count-based staleness check — listDirectory() uses the
// in-memory repoTree, so it costs 0 API calls — triggers a rebuild when the file
// count drifts. The index is a cache only: a missing/stale index always falls
// back to a full scan, so it can never serve data the directory doesn't have.
//
// This mirrors listDebateSessionsMeta() in fileIO.ts. Submissions are
// intentionally NOT indexed here: their records are mutable (status flips on
// approve/reject) under a split-ref write model (submit → main, approve/reject →
// session branch), so a count-based index would serve stale statuses. They keep
// per-file reads until the write flow is unified or moved to blob storage (t/695).

const COMMUNITY_INDEX_FILE = '_index.json';

// Bump when toEntry shape changes so stale caches are replaced on next list.
const CHAT_INDEX_VERSION = 'chat-v5'; // v5: short_title, title_provenance, title_model (t/2539); v2: added model (t/2779); v3: added pover (t/4721); v4: pseudonym display (t/693)
const DEBATE_INDEX_VERSION = 'debate-v4'; // v2: added model + turn_count (t/2362/t/2384); v3: pseudonym display (t/693); v4: camps (t/1313)
const OPED_INDEX_VERSION = 'oped-v5'; // v5: short_title, title_provenance, title_model, headline (t/2546); v2: added outlet (t/2993); v3: added tag (t/3991); v4: pseudonym display (t/693)
const INQUIRY_INDEX_VERSION = 'inquiry-v2'; // t/3621; v2: pseudonym display (t/693)

interface ListingIndexSpec<T> {
  dir: string;
  prefix: string;
  toEntry: (parsed: any) => T;
  malformedMessage: string;
  version: string;
}

interface ListingIndex<T> {
  version: string;
  entries: T[];
}

/** Direct-child item files in `dir` matching `prefix` (excludes `_index.json`). */
async function listIndexedFiles(dir: string, prefix: string): Promise<string[]> {
  const backend = getUserContentBackend();
  return (await backend.listDirectory(dir))
    .filter(f => f.startsWith(prefix) && f.endsWith('.json') && !f.endsWith('-glossary.json')); // t/1534: the admin glossary file sits beside the item files and is not an item; a bulk copy, export or mirror of this folder must skip it too (Security t/2161#26, debateItemFile.ts)
}

/** Full scan: read every item file, build the lean index, persist it (best-effort). */
async function rebuildListingIndex<T>(spec: ListingIndexSpec<T>): Promise<T[]> {
  const backend = getUserContentBackend();
  const files = await listIndexedFiles(spec.dir, spec.prefix);
  const entries: T[] = [];
  const fallbacksBefore = keylessFallbackCount();
  for (const f of files) {
    try {
      const raw = await backend.readFile(path.join(spec.dir, f));
      if (raw === null) continue;
      entries.push(spec.toEntry(JSON.parse(raw)));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'community',
        level: 'warn',
        message: spec.malformedMessage,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      /* skip malformed */
    }
  }
  // A build that had to show the fixed word because no pseudonym key was loaded must not be cached: the cached
  // copy would keep the fixed word after the key loads. Not persisting means the next read rebuilds (t/693#29).
  if (keylessFallbackCount() !== fallbacksBefore) { warnIndexNotPersisted(spec.dir); return entries; }
  // Best-effort: a read-only context (or exhausted API) just keeps full-scanning.
  const index: ListingIndex<T> = { version: spec.version, entries };
  await backend.writeFile(
    path.join(spec.dir, COMMUNITY_INDEX_FILE),
    JSON.stringify(index, null, 2),
  ).catch((err) => { log.server.warn({ err }, 'Community listing index write failed (best-effort)'); });
  return entries;
}

/**
 * Serve a community listing from its `_index.json`, rebuilding when the index is
 * absent (cold start), its version doesn't match the current toEntry schema, or its
 * entry count no longer matches the directory. A version mismatch (toEntry schema
 * change) forces a synchronous rebuild so callers always get up-to-date fields.
 * A count drift returns the cached copy immediately and rebuilds in the background.
 * Returns entries unsorted — callers apply their own sort.
 */
async function listViaIndex<T>(spec: ListingIndexSpec<T>): Promise<T[]> {
  const backend = getUserContentBackend();
  let cached: T[] | null = null;
  try {
    const raw = await backend.readFile(path.join(spec.dir, COMMUNITY_INDEX_FILE));
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      // Old format was a bare array; new format is { version, entries }.
      // Any version mismatch (incl. old format) → cache miss → synchronous rebuild.
      if (!Array.isArray(parsed) && parsed?.version === spec.version) {
        cached = (parsed as ListingIndex<T>).entries;
      }
    }
  } catch { /* telemetry — silent by design */ cached = null; }

  if (cached !== null) {
    try {
      const files = await listIndexedFiles(spec.dir, spec.prefix);
      if (files.length === cached.length) return cached;
      // Count drift — refresh in the background, serve the cached copy now for speed.
      void rebuildListingIndex(spec).catch((err) => { log.server.warn({ err }, 'Background community index rebuild failed'); });
      return cached;
    } catch {
      /* telemetry — silent by design */
      return cached; // tree unavailable — trust the index
    }
  }
  return rebuildListingIndex(spec);
}

// ── Community read ──

interface CommunityChatEntry {
  id: unknown; title: string; created_at: string; updated_at: string;
  mode: string; community_metadata: unknown; chat_model?: string;
}

interface CommunityDebateEntry {
  id: unknown; title: string; created_at: string; updated_at: string;
  phase: string; community_metadata: unknown;
  model?: string; turn_count?: number;
  camps?: DebateCamp[]; // t/1313: absent = unknown (no transcript), [] = no camp spoke
}

type CommunityOpEdTag = NonNullable<OpEdCommunityEntry['tag']>;

interface CommunityOpEdEntry {
  id: unknown; topic: string; created_at: string; updated_at: string;
  community_metadata: unknown;
  camps: string[];
  voice_count: number;
  tag?: CommunityOpEdTag;
}

/**
 * t/3991 (TL t/3960#3 cond 2; SO e/252#2 cond 1): the tagged member's scope, so a list row never labels
 * a one-wing essay as the whole camp's. Named reads only — `{ pov, tag, mode }` from the member's applied
 * tag, `label` (the wing name) from the tag registry. Absent for untagged sets.
 *
 * Two fallbacks, both WARNed (fallback-path logging):
 *  - a tag no longer in the registry (retired after the set was stored) keeps the tag with its id as the
 *    label. Dropping it would show the essay as the whole camp's — the misattribution this field prevents.
 *  - a malformed applied tag is omitted: there is nothing trustworthy to show.
 */
function communityOpEdTag(setId: unknown, opeds: unknown): CommunityOpEdTag | undefined {
  if (!Array.isArray(opeds)) return undefined;
  const tagged = opeds.filter((m): m is { tag: unknown } =>
    !!m && typeof m === 'object' && (m as { tag?: unknown }).tag !== undefined);
  if (tagged.length === 0) return undefined;
  if (tagged.length > 1) {
    log.server.warn({ setId, taggedMembers: tagged.length },
      'Community op-ed index: more than one tagged member (a tag applies to one camp) — using the first');
  }
  const parsed = AppliedTagSchema.safeParse(tagged[0].tag);
  if (!parsed.success) {
    log.server.warn({ setId, issues: parsed.error.issues.map((i) => i.message) },
      'Community op-ed index: malformed applied tag on a member — omitting the tag from the list entry');
    return undefined;
  }
  const { pov, tag, mode } = parsed.data;
  const label = loadPovTagRegistry().povs[pov]?.find((e) => e.id === tag)?.label;
  if (label === undefined) {
    log.server.warn({ setId, pov, tag },
      'Community op-ed index: tag not in the registry (retired?) — showing the tag id as its label');
  }
  return { pov, tag, mode, label: label ?? tag };
}

interface CommunityInquiryEntry {
  id: unknown; question: string; created_at: string; updated_at: string;
  community_metadata: unknown;
  camps: string[];
  verdict_count: number;
}

export async function listCommunityChats(): Promise<unknown[]> {
  const items = await listViaIndex<CommunityChatEntry>({
    dir: communityChatsDir(),
    prefix: 'chat-',
    version: CHAT_INDEX_VERSION,
    malformedMessage: 'Skipping malformed community chat file',
    toEntry: (parsed) => ({
      id: parsed.id,
      title: parsed.title || 'Untitled',
      created_at: parsed.created_at || '',
      updated_at: parsed.updated_at || parsed.created_at || '',
      mode: parsed.mode || '',
      community_metadata: stripOriginalId(parsed.community_metadata || null), // t/856
      ...(typeof parsed.chat_model === 'string' ? { model: parsed.chat_model } : {}), ...chatShortTitleFields(parsed), // t/2539
      // Read-only projection: only a known AI camp id passes through; anything else is dropped.
      ...((AI_POVERS as readonly unknown[]).includes(parsed.pover) ? { pover: parsed.pover } : {}),
    }),
  });
  return [...items].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

export async function listCommunityDebates(): Promise<unknown[]> {
  const items = await listViaIndex<CommunityDebateEntry>({
    dir: communityDebatesDir(),
    prefix: 'debate-',
    version: DEBATE_INDEX_VERSION,
    malformedMessage: 'Skipping malformed community debate file',
    toEntry: (parsed) => ({
      id: parsed.id,
      title: parsed.title || parsed.topic?.final || parsed.topic?.original || 'Untitled Debate',
      created_at: parsed.created_at || '',
      updated_at: parsed.updated_at || parsed.created_at || '',
      phase: parsed.phase || 'unknown',
      community_metadata: stripOriginalId(parsed.community_metadata || null), // t/856
      model: typeof parsed.debate_model === 'string' ? parsed.debate_model : undefined,
      turn_count: Array.isArray(parsed.transcript)
        ? parsed.transcript.filter((t: { type: string }) => t.type === 'statement' || t.type === 'opening').length
        : undefined,
      ...(Array.isArray(parsed.transcript) ? { camps: campsFromTranscript(parsed.transcript) } : {}),
    }),
  });
  return [...items].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

export async function listCommunityOpEds(): Promise<unknown[]> {
  const items = await listViaIndex<CommunityOpEdEntry>({
    dir: communityOpedsDir(),
    prefix: 'oped-',
    version: OPED_INDEX_VERSION,
    malformedMessage: 'Skipping malformed community op-ed file',
    toEntry: (parsed) => {
      const tag = communityOpEdTag(parsed.id, parsed.opeds);
      return {
        id: parsed.id,
        topic: typeof parsed.topic === 'string' ? parsed.topic || 'Untitled' : 'Untitled',
        created_at: parsed.created_at || '',
        updated_at: parsed.updated_at || parsed.created_at || '',
        community_metadata: stripOriginalId(parsed.community_metadata || null),
        camps: Array.isArray(parsed.opeds)
          ? [...new Set<string>((parsed.opeds as { pov?: string }[]).map(m => m.pov).filter((p): p is string => Boolean(p)))]
          : [],
        voice_count: Array.isArray(parsed.opeds) ? (parsed.opeds as unknown[]).length : 0,
        outlet: typeof parsed.params?.outlet === 'string' ? parsed.params.outlet : undefined,
        ...(tag ? { tag } : {}), ...opEdListingTitleFields(parsed), // t/2546
      };
    },
  });
  return [...items].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

export async function listCommunityInquiries(): Promise<unknown[]> {
  const items = await listViaIndex<CommunityInquiryEntry>({
    dir: communityInquiriesDir(),
    prefix: 'inquiry-',
    version: INQUIRY_INDEX_VERSION,
    malformedMessage: 'Skipping malformed community inquiry file',
    toEntry: (parsed) => ({
      id: parsed.id,
      question: typeof parsed.request?.question === 'string' ? parsed.request.question || 'Untitled' : 'Untitled',
      created_at: parsed.created_at || '',
      updated_at: parsed.updated_at || parsed.created_at || '',
      community_metadata: stripOriginalId(parsed.community_metadata || null),
      camps: Array.isArray(parsed.campVerdicts)
        ? [...new Set<string>((parsed.campVerdicts as { camp?: string }[]).map(v => v.camp).filter((c): c is string => Boolean(c)))]
        : [],
      verdict_count: Array.isArray(parsed.campVerdicts) ? (parsed.campVerdicts as unknown[]).length : 0,
    }),
  });
  return [...items].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

/** Community type union used by the reader/copy/removal surface (plural, matches published dir names). */
export type CommunityType = 'chats' | 'debates' | 'opeds' | 'inquiries';

/**
 * t/3650 (SO review of t/3621, e/198#3 condition 1): the dir/prefix selection used to be a ternary
 * chain with an implicit `else` falling through to opeds — TypeScript couldn't catch a missed arm
 * the next time a type is added to the union; it would silently misfile into community/opeds/. An
 * exhaustive switch with an `assertNever` default converts that into a compile error. No behavior
 * change — same dir/prefix per type, just a structure the compiler can verify.
 */
export function communityDirAndPrefix(type: CommunityType): { dir: string; prefix: string } {
  switch (type) {
    case 'chats': return { dir: communityChatsDir(), prefix: 'chat-' };
    case 'debates': return { dir: communityDebatesDir(), prefix: 'debate-' };
    case 'opeds': return { dir: communityOpedsDir(), prefix: 'oped-' };
    case 'inquiries': return { dir: communityInquiriesDir(), prefix: 'inquiry-' };
    default: return assertNeverCommunityType(type);
  }
}

function assertNeverCommunityType(type: never): never {
  throw new Error(`Unhandled community type: ${String(type)}`);
}

/** t/4894: the display field an admin rename writes, per type (TL-specified: chats/debates/inquiries
 *  use `title`; opeds use `topic`). Same exhaustive-switch guard as communityDirAndPrefix. */
function renameFieldFor(type: CommunityType): 'title' | 'topic' | 'short_title' {
  switch (type) {
    case 'chats': return 'short_title'; // t/2539: a chat's short title, never its `title`
    case 'debates': return 'title';
    case 'inquiries': return 'title';
    case 'opeds': return 'short_title'; // t/2546: an op-ed's short title, never its topic or headline
    default: return assertNeverCommunityType(type);
  }
}

/** Read with a version token usable as writeFile's `baseSha` CAS precondition (t/4187).
 *  `readFileWithVersion` is optional on StorageBackend (test doubles may omit it); every
 *  production backend implements it. Falls back to an empty version, matching
 *  `readFileWithVersionOrFallback` in fileIO.ts (a different module-scoped backend, so not reused directly). */
export async function readCommunityFileWithVersion(
  backend: StorageBackend, filePath: string,
): Promise<{ content: string; version: string } | null> {
  if (backend.readFileWithVersion) return backend.readFileWithVersion(filePath);
  const content = await backend.readFile(filePath);
  return content === null ? null : { content, version: '' };
}

export async function loadCommunityItem(type: CommunityType, id: string): Promise<unknown | null> {
  assertSafeId(id, 'community id'); // block path traversal (M2)
  const backend = getUserContentBackend();
  const { dir, prefix } = communityDirAndPrefix(type);
  const raw = await backend.readFile(path.join(dir, `${prefix}${id}.json`));
  if (!raw) return null;
  const published = type === 'debates' ? await loadPublishedTaxonomyIds() : undefined; // t/1832: only a debate carries taxonomy references
  const parsed = projectStoredForRead(type, JSON.parse(raw) as Record<string, unknown>, published);
  // t/856: don't expose the pre-share private UUID in public responses.
  if (parsed.community_metadata) parsed.community_metadata = stripOriginalId(parsed.community_metadata);
  return parsed;
}

/**
 * t/3430: discriminates why a lookup failed. `'absent'` = the blob doesn't exist (wrong id,
 * or a genuinely missing record) — ordinary, expected, never corruption. `'empty'` = the blob
 * exists but has no voices (the ADR-001 guard) — a GitHub API silent-empty response or real
 * data corruption; callers should treat this as a signal worth logging.
 */
export type CommunityOpEdLookup =
  | { found: true; item: Record<string, unknown> }
  | { found: false; reason: 'absent' | 'empty' };

/**
 * Internal accessor for a community op-ed — returns the raw parsed item including
 * full community_metadata (not stripped for public exposure). Intended for
 * share-projection callers that need submittedBy and the full voice list.
 * ADR-001 non-empty guard: reason 'empty' means the item has no voices, which indicates
 * a GitHub API silent-empty response rather than a legitimate zero-voice item.
 */
export async function getCommunityOpEd(id: string): Promise<CommunityOpEdLookup> {
  assertSafeId(id, 'community oped id');
  const backend = getUserContentBackend();
  const raw = await backend.readFile(path.join(communityOpedsDir(), `oped-${id}.json`));
  if (raw === null) return { found: false, reason: 'absent' };
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  // ADR-001: GitHub API can return empty content on network hiccups; a real oped always has voices.
  if (!Array.isArray(parsed.opeds) || (parsed.opeds as unknown[]).length === 0) {
    return { found: false, reason: 'empty' };
  }
  return { found: true, item: parsed };
}

/**
 * t/3483: the idempotent mint-and-project sequence, extracted from routes/community.ts's
 * manual-mint handler so the mint-on-approve hook and the one-time backfill can reuse the
 * exact same guard + write path (one path, not three copies to drift). Never throws on
 * absent/empty/malformed — callers get a discriminated `skipped` outcome instead, since
 * both call sites (approve, backfill) need to keep going / not fail on a bad item.
 */
export async function mintAndProjectCommunityOpEd(id: string, submittedBy: string): Promise<
  | { outcome: 'minted'; shareId: string }
  | { outcome: 'already-shared'; shareId: string }
  | { outcome: 'skipped'; reason: 'absent' | 'empty' | 'malformed' }
> {
  const lookup = await getCommunityOpEd(id);
  if (!lookup.found) return { outcome: 'skipped', reason: lookup.reason };

  const it = lookup.item as { topic?: unknown; opeds?: unknown };
  if (!it.topic || !Array.isArray(it.opeds) || it.opeds.length === 0) {
    return { outcome: 'skipped', reason: 'malformed' };
  }

  const owner = communityItemOwnerKey(lookup.item, id) ?? submittedBy; // t/693: the stored owner key wins over a caller's display
  const alreadyShared = !!(await getCommunityOpedShareEntry(id));
  const shareId = await mintCommunityOpedShare(id, owner);
  await writePublicCommunityOpEd(lookup.item as unknown as CommunityOpEdItem, shareId);
  return { outcome: alreadyShared ? 'already-shared' : 'minted', shareId };
}

/**
 * t/3483 Part C — one-time (safe to re-run) backfill: mints + projects a public share for
 * every existing community op-ed that doesn't have one yet, so the public index
 * (GET /api/public/opeds) is complete immediately rather than waiting on someone to click
 * Share on each item. Sequential, not parallel — a few hundred items is not a latency
 * concern for an admin-triggered one-time op, and it keeps registry-write contention low.
 */
export async function backfillCommunityOpedShares(): Promise<{
  minted: number; alreadyShared: number; skipped: number; skippedIds: string[];
}> {
  const items = await listCommunityOpEds() as { id: string }[];
  let minted = 0;
  let alreadyShared = 0;
  const skippedIds: string[] = [];

  for (const it of items) {
    const result = await mintAndProjectCommunityOpEd(it.id, ''); // t/693: the mint reads the owner key from the stored item
    if (result.outcome === 'minted') minted++;
    else if (result.outcome === 'already-shared') alreadyShared++;
    else {
      skippedIds.push(it.id);
      log.server.warn({ id: it.id, reason: result.reason }, 'Community op-ed backfill: skipped malformed/empty item');
    }
  }

  log.server.info({ minted, alreadyShared, skipped: skippedIds.length }, 'Community op-ed share backfill complete');
  return { minted, alreadyShared, skipped: skippedIds.length, skippedIds };
}

// ── Submissions ──

interface Submission {
  id: string;
  type: 'chat' | 'debate' | 'oped' | 'inquiry';
  originalId: string;
  submittedBy: string;
  submittedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  note?: string;
  rejectionReason?: string;
  data: unknown;
}

/** t/3650: exhaustive-switch counterpart to communityDirAndPrefix for the singular Submission.type
 *  union (approveSubmission's only caller) — same anti-silent-misfile guard, separate helper because
 *  it's a different union (singular 'chat'/'debate'/... vs. the reader surface's plural). */
function submissionDirAndPrefix(type: Submission['type']): { dir: string; prefix: string } {
  switch (type) {
    case 'chat': return { dir: communityChatsDir(), prefix: 'chat-' };
    case 'debate': return { dir: communityDebatesDir(), prefix: 'debate-' };
    case 'oped': return { dir: communityOpedsDir(), prefix: 'oped-' };
    case 'inquiry': return { dir: communityInquiriesDir(), prefix: 'inquiry-' };
    default: return assertNeverCommunityType(type);
  }
}

export async function submitToCommunity(type: 'chat' | 'debate' | 'oped' | 'inquiry', itemData: unknown, note?: string): Promise<{ submissionId: string }> {
  const userId = getStorageUserId();
  const backend = getUserContentBackend();
  const dir = submissionsDir();

  // Rate limit: max pending submissions per user (t/929: runtime-configurable, default 20)
  const maxPendingPerUser = getConfig().community.maxPendingPerUser;
  const existing = await listSubmissionsForUser(userId);
  const pending = existing.filter(s => s.status === 'pending');
  if (pending.length >= maxPendingPerUser) {
    throw Object.assign(new Error(`Maximum ${maxPendingPerUser} pending submissions allowed`), { statusCode: 429 });
  }

  // L7 (t/720): global pending-queue cap — backstop against many users (or
  // anonymous sessions) collectively exhausting the review queue / storage.
  const GLOBAL_PENDING_CAP = getConfig().community.globalPendingCap; // t/929: runtime-configurable (default 500)
  const allSubmissions = await listSubmissions() as Submission[];
  const allPending = allSubmissions.filter(x => x.status === 'pending');
  if (allPending.length >= GLOBAL_PENDING_CAP) {
    throw Object.assign(new Error('Community submission queue is full; please try again later.'), { statusCode: 503 });
  }

  // t/3621: an inquiry submission carries only { id: jobId } — the server loads the stored result
  // itself rather than trusting a client-supplied body. loadInquiryResult is auth-scoped to the
  // calling session's own user (t/3574/ADR-0002 §8), so this also structurally prevents publishing
  // another user's inquiry even if a client sends someone else's jobId. An InquiryResult carries
  // TrustState/calibration/convergence fields the UI renders as platform-generated authority claims
  // (t/3576 generated-not-hand-applied) — never accept those from the client (TL, t/3621#3).
  let dataToStore = itemData;
  if (type === 'inquiry') {
    const jobId = (itemData as { id?: unknown })?.id;
    if (typeof jobId !== 'string' || !jobId) {
      throw Object.assign(new Error('inquiry submission requires { id: jobId }'), { statusCode: 400 });
    }
    const result = await loadInquiryResult(jobId);
    if (!result) throw Object.assign(new Error('Inquiry result not found'), { statusCode: 404 });
    // t/3621 SO review (e/198#3 condition 4): `created_at` is deliberately the RUN date (when the
    // inquiry was executed, from InquiryResultSummary.createdAt) — NOT the community-submission
    // date, which is separately stamped as community_metadata.submitted_at in sanitizeForCommunity.
    // For a research artifact, when the answer was produced is the meaningful sort/display date;
    // when it happened to be shared to Community is not. The two are expected to diverge.
    const summaries = await listInquiryResults();
    const createdAt = summaries.find(s => s.jobId === jobId)?.createdAt ?? new Date().toISOString();
    dataToStore = { ...result, id: jobId, created_at: createdAt };
  }

  const item = dataToStore as { id: string };
  const sourceId = sourceIdOf(type, dataToStore); // op-eds: set_id (an op-ed set has no `id`), else id (t/1743)

  await assertNotCommunityReshare(type, dataToStore, userId); // t/2469: a copy of a published community debate is not shared again (409 already_published); t/1204 below: the same source twice
  const { dir: itemDir, prefix: itemPrefix } = submissionDirAndPrefix(type);
  await assertNotDuplicateSubmission(allSubmissions, type, sourceId, (id) => path.join(itemDir, `${itemPrefix}${id}.json`), (p) => backend.readFile(p), assertSafeId);

  const submissionId = crypto.randomUUID();
  const submission: Submission = {
    id: submissionId,
    type,
    originalId: sourceId ?? item.id,
    submittedBy: userId,
    submittedAt: new Date().toISOString(),
    status: 'pending',
    note,
    data: dataToStore,
  };

  // t/700: community submissions live in Azure Blob (no git branches), so the
  // ref:'main' overlay-bypass that was needed on the GitHub backend (t/694) is gone.
  await backend.writeFile(
    path.join(dir, `sub-${submissionId}.json`),
    JSON.stringify(submission, null, 2),
  );

  log.server.info({ submissionId, type, userId }, 'Community submission created');

  // Admin submissions are auto-approved — skip the pending queue.
  if (isAdmin()) {
    await approveSubmission(submissionId);
    log.server.info({ submissionId, type, userId }, 'Admin submission auto-approved');
  }

  return { submissionId };
}

async function listSubmissionsForUser(userId: string): Promise<Submission[]> {
  const backend = getUserContentBackend();
  const dir = submissionsDir();
  const files = (await backend.listDirectory(dir)).filter(f => f.startsWith('sub-') && f.endsWith('.json'));
  const subs: Submission[] = [];
  for (const f of files) {
    try {
      const raw = await backend.readFile(path.join(dir, f));
      if (raw === null) continue;
      const s = JSON.parse(raw) as Submission;
      if (s.submittedBy === userId) subs.push(s);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'community',
        level: 'warn',
        message: 'Skipping malformed submission file (user list)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      /* skip */
    }
  }
  return subs;
}

export async function listSubmissions(statusFilter?: string): Promise<unknown[]> {
  const backend = getUserContentBackend();
  const dir = submissionsDir();
  const files = (await backend.listDirectory(dir)).filter(f => f.startsWith('sub-') && f.endsWith('.json'));
  const subs: Submission[] = [];
  for (const f of files) {
    try {
      const raw = await backend.readFile(path.join(dir, f));
      if (raw === null) continue;
      const s = JSON.parse(raw) as Submission;
      if (!statusFilter || s.status === statusFilter) subs.push(s);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'community',
        level: 'warn',
        message: 'Skipping malformed submission file (admin list)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      /* skip */
    }
  }
  return subs.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

// t/2037: the traversal + key-set + secret-prefix screen now live in the shared
// lib/sanitize module (byte-identical logic, parity-verified across the server and
// desktop copies before extraction). This is the server binding: inject the pino +
// ALS-aware `sanitizeUserText` as the per-string sanitizer; the `withSanitizeBudget`
// ALS wrap stays OUTSIDE the traversal (server-HTTP-only concern, t/2033#6). Kept as a
// one-arg export so the t/2032 regression suite exercises the real server wiring
// unchanged — a binding wrapper carries no traversal logic, so it can't drift.
export function stripSensitiveKeys(obj: unknown): unknown {
  return stripSensitiveKeysCore(obj, sanitizeUserText);
}

/** t/856, t/693: community_metadata as served to any reader: no pre-share private UUID, no storage id, and a
 *  pseudonym for an item published before t/693. The stored file is not changed. */
function stripOriginalId(meta: unknown): unknown {
  return publicCommunityMetadata(meta);
}

/** Project a ChatEntry onto community-safe fields.
 *  Includes raw_prompt and raw_response per PI decision (t/345): submitted chats' raw fields are public. */
function projectChatEntry(entry: unknown): Record<string, unknown> | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const e = entry as Record<string, unknown>;
  return {
    id: e.id,
    timestamp: e.timestamp,
    speaker: e.speaker,
    content: e.content,
    taxonomy_refs: e.taxonomy_refs,
    ...(e.policy_refs !== undefined ? { policy_refs: e.policy_refs } : {}),
    ...(e.metadata !== undefined ? { metadata: e.metadata } : {}),
    ...(e.url_context_metadata !== undefined ? { url_context_metadata: e.url_context_metadata } : {}),
    // t/345: raw_prompt and raw_response are public — submitted chats' context is community-readable
    ...(e.raw_prompt !== undefined ? { raw_prompt: e.raw_prompt } : {}),
    ...(e.raw_response !== undefined ? { raw_response: e.raw_response } : {}),
  };
}

/** Project a DebateTranscriptEntry onto community-safe fields (t/196#25 item 3).
 *  Dropped with no community reader: intervention_metadata, provider_model, degraded, addressing, and
 *  `model` (a model id, owner-only by analogy with debate model ids, t/196#25 item 6). errorMessage is
 *  kept (DebateWorkspace shows it). Never carries raw_prompt or raw_response (debate entries never do). */
function projectTranscriptEntry(entry: unknown, published?: PublishedOrStored): Record<string, unknown> | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const e = entry as Record<string, unknown>;
  const meta = e.metadata && typeof e.metadata === 'object' ? (e.metadata as Record<string, unknown>) : undefined;
  const narrowedMeta = narrowTranscriptMetadata(meta, published); // t/196#25 item 3, t/940, t/1832
  return {
    id: e.id,
    timestamp: e.timestamp,
    type: e.type,
    speaker: e.speaker,
    content: e.content,
    taxonomy_refs: e.taxonomy_refs,
    ...(e.policy_refs !== undefined ? { policy_refs: e.policy_refs } : {}),
    ...(narrowedMeta !== undefined ? { metadata: narrowedMeta } : {}),
    ...(e.summaries !== undefined ? { summaries: e.summaries } : {}),
    ...(e.display_tier !== undefined ? { display_tier: e.display_tier } : {}),
    ...(e.caveats !== undefined ? { caveats: e.caveats } : {}),
    ...(e.status !== undefined ? { status: e.status } : {}),
    ...(e.errorMessage !== undefined ? { errorMessage: e.errorMessage } : {}),
  };
}

/** Keys of a NeutralEvaluation that the community renderer reads. The three diagnostics_* keys
 *  (prompt, raw response, timing) and any future key are owner-only (t/196#25 item 1). evaluation_invalid
 *  and invalid_reason have no community reader (Security, t/196 p/238#2), so they are owner-only. */
const COMMUNITY_NEUTRAL_EVALUATION_KEYS: ReadonlySet<string> = new Set([
  'checkpoint', 'timestamp', 'cruxes', 'claims', 'overall_assessment',
]);

/** Crux keys the community renderer reads. Crux.embedding (a 384-dim vector of the description) is
 *  owner-only: no community reader (Security, t/196 p/238#2). */
const COMMUNITY_CRUX_KEYS: ReadonlySet<string> = new Set([
  'id', 'description', 'disagreement_type', 'speakers_involved', 'status', 'confidence',
]);

/** Structural projection of one neutral evaluation (t/196#25 item 1, p/238#2 blocker). */
function projectNeutralEvaluation(entry: unknown): Record<string, unknown> | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const evaluation = Object.fromEntries(Object.entries(entry as Record<string, unknown>).filter(([k]) => COMMUNITY_NEUTRAL_EVALUATION_KEYS.has(k)));
  if (Array.isArray(evaluation.cruxes)) {
    evaluation.cruxes = evaluation.cruxes
      .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
      .map(c => Object.fromEntries(Object.entries(c).filter(([k]) => COMMUNITY_CRUX_KEYS.has(k))));
  }
  return evaluation;
}

/** Structural projection of adaptive_staging (t/196#25 item 4): enabled, step_mode, and the phase only. */
function projectAdaptiveStaging(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const a = value as Record<string, unknown>;
  const phase = a.phase_state && typeof a.phase_state === 'object'
    ? { current_phase: (a.phase_state as Record<string, unknown>).current_phase }
    : undefined;
  return {
    enabled: a.enabled,
    ...(a.step_mode !== undefined ? { step_mode: a.step_mode } : {}),
    ...(phase !== undefined ? { phase_state: phase } : {}),
  };
}

/** Module-level allowlist for community projection (t/196).
 *  Each submission type's allowlist is explicitly defined below. Owner-only fields
 *  (source_content, config, etc.) are intentionally excluded. New fields added to a type
 *  must be explicitly allowed here; unknown fields default to dropped (default-deny).
 *  Debate: source_content/source_ref are owner-only (TL ruling t/196#23, fail closed).
 *  - Inquiry: handled separately via fieldClassification matrix (t/3648) */
const COMMUNITY_PROJECTION_ALLOWLIST: Record<Submission['type'], ReadonlySet<string>> = {
  chat: new Set([
    'id', 'title', 'created_at', 'updated_at', 'mode', 'topic', 'pover', 'transcript', 
    'chat_model', 'temperature', 'pov_tag', 'tag_mode', 'community_metadata', ...CHAT_TITLE_KEYS // t/2539: projected by projectChatTitleValue
  ]),
  // Debate: the 13 keys ruled in t/196#25 plus context_summaries (t/918). Transcript, neutral_evaluations,
  // adaptive_staging and argument_network are projected structurally (projectTranscriptEntry,
  // projectNeutralEvaluation, projectAdaptiveStaging, projectArgumentNetwork). Everything else is owner-only, including stages (t/196#19, reverses t/171),
  // prompt_config, origin, metadata, diagnostics, position_drift, convergence_signals, and model ids
  // (debate_model, speaker_models, model_tier, protocol_id: t/196#25 item 6, not covered by t/345).
  // community_metadata is set server-side after projection, so it is not listed here.
  debate: new Set([
    'id', 'title', 'created_at', 'updated_at', 'topic', 'phase', 'audience', 'active_povers',
    'transcript', 'argument_network', 'neutral_evaluations', 'source_type', 'adaptive_staging', 'context_summaries', 'lead_image', 'round_titles', // t/2291 (projectRoundTitles); t/2248: read-side only; set by approval, never from input
    'glossary', // t/1534: the generated glossary (session.glossary), projected by projectSessionGlossary
    'public_additions_degraded', // t/1837: server-set marker of a publish made while the taxonomy lookup was down (t/1838 re-derives those)
    ...PUBLIC_ADDITION_KEYS, // t/1832: built by projectDebatePublicAdditions, never copied from the input (the loop below skips them)
  ]),
  oped: new Set(['id', 'topic', 'params', 'opeds', 'camps', 'voice_count', 'outlet', 'tag', 'created_at', 'updated_at', 'community_metadata', 'set_id', 'schema_version', ...CHAT_TITLE_KEYS]), // t/2546: projected by projectChatTitleValue
  inquiry: new Set(), // inquiry handled separately via fieldClassification
};

/** Per-key value projection for an allowlisted key. Returns undefined to omit the key. Structural
 *  projections (transcript entries, neutral_evaluations, adaptive_staging) run here; all other values
 *  pass through unchanged. */
function projectDebateValue(key: string, value: unknown, published?: PublishedOrStored): unknown {
  if (key === 'transcript') return Array.isArray(value) ? value.map(e => projectTranscriptEntry(e, published)).filter((e): e is Record<string, unknown> => e !== undefined) : undefined;
  if (key === 'neutral_evaluations' && Array.isArray(value)) return value.map(e => projectNeutralEvaluation(e)).filter((e): e is Record<string, unknown> => e !== undefined);
  if (key === 'adaptive_staging') return projectAdaptiveStaging(value);
  if (key === 'argument_network') return projectArgumentNetwork(value);
  if (key === 'public_additions_degraded') return projectDegradedMarker(value);
  if (key === 'lead_image') return projectLeadImageForRead(value, published); if (key === 'round_titles') return projectRoundTitles(value); // t/2291
  if (key === 'context_summaries' || key === 'glossary') return projectDebateExtraKey(key, value);
  return key === 'topic' ? projectTopic(value) : value;
}

function projectAllowedValue(type: Submission['type'], key: string, value: unknown, published?: PublishedOrStored): unknown {
  if (type === 'debate') return projectDebateValue(key, value, published);
  if (key === 'transcript') {
    return type === 'chat' && Array.isArray(value)
      ? value.map(e => projectChatEntry(e)).filter((e): e is Record<string, unknown> => e !== undefined)
      : undefined;
  }
  if (key === 'topic') return projectTopic(value);
  return (type === 'chat' || type === 'oped') && CHAT_TITLE_KEYS.includes(key) ? projectChatTitleValue(key, value) : value;
}

/** t/196: allowlist-project a value onto a subset of community-safe fields, dropping unknowns.
 *  Each submission type carries different fields; the allowlist keeps the surface stable when
 *  new fields are added. Structural projection for nested transcript entries excludes owner-only
 *  fields (raw_prompt/raw_response). Per-type, with WARN on dropped fields (log-only in prod, test assertion).
 *  The pattern mirrors @lib/inquiry/fieldClassification (t/3648) — explicit positive projection
 *  beats an ever-growing denylist for security. */
function projectToCommunityAllowlist(
  data: Record<string, unknown> | undefined,
  type: Submission['type'],
  published?: PublishedOrStored,
): { out: Record<string, unknown>; degraded: boolean; omitted: string[] } {
  if (!data) return { out: {}, degraded: false, omitted: [] };
  if (type === 'inquiry') return { out: data, degraded: false, omitted: [] }; // inquiry is handled separately via fieldClassification

  const allowlist = COMMUNITY_PROJECTION_ALLOWLIST[type];
  const out: Record<string, unknown> = {};
  const droppedFields: string[] = [];

  for (const [key, value] of Object.entries(data)) {
    if (type === 'debate' && PUBLIC_ADDITION_KEYS.includes(key)) continue; // t/1832: re-built below, so an input value is never passed through
    if (allowlist.has(key)) {
      const projected = projectAllowedValue(type, key, value, published);
      if (projected !== undefined) out[key] = projected;
    } else {
      droppedFields.push(key);
    }
  }

  // t/196: DEBUG log dropped fields in prod (fields added but not allowlisted — producer oversight we need to catch)
  if (droppedFields.length > 0) {
    if (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development') {
      log.server.warn(
        { type, droppedFields: droppedFields.slice(0, 20) },
        `sanitizeForCommunity: dropped ${droppedFields.length} unknown field(s) from ${type} submission (t/196 — check if these should be allowlisted)`,
      );
    } else {
      log.server.debug(
        { type, fieldCount: droppedFields.length },
        `sanitizeForCommunity: dropped ${droppedFields.length} field(s) from ${type} (prod — debug only)`,
      );
    }
  }

  if (type !== 'debate') return { out, degraded: false, omitted: [] };
  const { additions, degraded, omitted } = projectDebatePublicAdditions(data, published); // t/1832: their own projector, raw at submit, stored at read
  return { out: Object.assign(out, additions), degraded, omitted };
}

/** t/940 (Security t/940#8): blobs stored before the t/196 allowlist reached prod hold owner-only fields (diagnostics,
 *  model ids, source_url). A read serves only allowlisted keys; the stored file is unchanged (cleanup is PI-gated). */
export function projectStoredForRead(type: CommunityType, stored: Record<string, unknown>, published?: PublishedOrStored): Record<string, unknown> {
  const t = ({ chats: 'chat', debates: 'debate', opeds: 'oped' } as const)[type as 'chats' | 'debates' | 'opeds'];
  if (!t) return stored;
  const extra = Object.keys(stored).filter(k => k !== 'community_metadata' && !COMMUNITY_PROJECTION_ALLOWLIST[t].has(k)).length;
  if (extra > 0) log.server.info({ type, id: stored.id, extraKeys: extra }, 'Community read: stored item held non-allowlisted keys; served projected (t/940)');
  const { out, degraded } = projectToCommunityAllowlist(stored, t, published);
  return { ...(t === 'oped' ? stripOpEdStagesForCommunity(out) : out), ...(degraded ? { projection_degraded: ['injection_manifest'] } : {}), ...(stored.community_metadata === undefined ? {} : { community_metadata: stored.community_metadata }) };
}

function sanitizeForCommunity(data: unknown, submittedBy: string, type: Submission['type'], published?: PublishedIds): unknown {
  // t/2031: bound the ENTIRE recursive strip/sanitize walk under one wall-time
  // budget so a many-field crafted submission can't amplify per-field sanitize cost
  // into a multi-minute event-loop block (Server Community sign-off e/53#3; the
  // budget is re-entrant-safe, so any nested sanitizeDeep composes rather than
  // reseeding). Behavior-preserving: legit submissions finish in ~ms, far under budget.
  let d = withSanitizeBudget(
    () => stripSensitiveKeys(JSON.parse(JSON.stringify(data))),
  ) as Record<string, unknown>;

  // t/196: allowlist-project per submission type (top-level keys only)
  const projected = projectToCommunityAllowlist(d, type, published); // a submit never stores projection_degraded: it is a read-time flag
  d = projected.out; delete d.lead_image; // t/2248: a submitted lead_image is never published as is; approval sets it
  applyDegradedMarker(d, projected.omitted); // lookup down + something omitted: record it for t/1838's backfill (a submitted marker is discarded)

  // t/171: an op-ed's per-stage prompts carry the user's source material; never publish them.
  // This is now part of the allowlist-based filtering but needs special handling for nested arrays.
  if (type === 'oped') d = stripOpEdStagesForCommunity(d);

  if (type === 'inquiry') {
    // t/3651: `id`/`created_at` are community-projection-owned bridging fields stamped by
    // submitToCommunity (t/3621), not part of InquiryResultSchema — the matrix classifies only
    // contract fields (t/3651#7's "not part of this matrix" note), so they're preserved explicitly
    // rather than dropped as unclassified. `id` is re-minted below regardless.
    const { id, created_at, ...contractFields } = d;
    const projected = projectInquiryFields(contractFields, 'community', '') as Record<string, unknown>;
    // t/3742 (TL p/613#61): a degraded run (censored/api_ceiling) must not surface a synthesized
    // headline to ANY reader, community included — this sanitizer, not generation, is the actual
    // security boundary (generation decides whether to PRODUCE a headline; this decides whether to
    // PUBLISH it). Suppress at construction, mirroring the matrix's own field-classification
    // discipline. WARN on suppress: reaching this path means generation populated the field for a
    // degraded run — a producer bug (t/3735's scope), and it must be loud, not silently corrected.
    if (projected.synthesizedHeadline !== undefined) {
      const { truncated, terminationReason } = deriveTruncation(data as InquiryResult);
      if (truncated) {
        delete projected.synthesizedHeadline;
        log.server.warn(
          { terminationReason },
          'sanitizeForCommunity: suppressed synthesizedHeadline on a degraded-trust inquiry run (producer bug — generation should not have populated it, t/3742)',
        );
      }
    }
    d = { ...projected, id, created_at };
  }
  d.community_metadata = {
    submitted_by_display: communityPseudonym(submittedBy),
    owner_storage_id: submittedBy, // t/693: server-only owner key; the display above is a keyed pseudonym
    submitted_at: new Date().toISOString(),
    approved_at: new Date().toISOString(),
    original_id: d.id,
  };
  d.id = crypto.randomUUID();
  return d;
}

/**
 * t/3483 Part B: mint + project the public share at approve time (not submit — the item is
 * unreviewed until now) so it appears on the public index without anyone clicking Share.
 * Never fails the approve: a WARN'd item (thrown error or skipped outcome) is caught by the
 * next backfill run (idempotent).
 */
async function autoShareApprovedOped(communityId: string, submittedBy: string): Promise<void> {
  try {
    const result = await mintAndProjectCommunityOpEd(communityId, submittedBy);
    if (result.outcome === 'skipped') {
      log.server.warn(
        { communityId, reason: result.reason },
        'Community op-ed auto-share on approve skipped — item approved but not indexed; backfill will catch it if fixed',
      );
    }
  } catch (err) {
    log.server.warn(
      { err, communityId },
      'Community op-ed auto-share on approve failed — item approved but not yet indexed; backfill will catch it',
    );
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Community op-ed auto-share on approve failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

export async function approveSubmission(
  submissionId: string,
  edits?: Record<string, unknown>,
): Promise<{ communityId: string }> {
  assertSafeId(submissionId, 'submission id'); // t/850: defense-in-depth parity with sibling fns
  const backend = getUserContentBackend();
  const subPath = path.join(submissionsDir(), `sub-${submissionId}.json`);
  const raw = await backend.readFile(subPath);
  if (!raw) throw Object.assign(new Error('Submission not found'), { statusCode: 404 });

  const submission = JSON.parse(raw) as Submission;
  if (submission.status !== 'pending') throw Object.assign(new Error(`Submission already ${submission.status}`), { statusCode: 409 });

  // Edit-on-promote (t/650 AC#4): shallow-merge admin edits (e.g. title /
  // description) onto the data before sanitizing + publishing. The user's stored
  // submission is left as-is — edits affect only the published copy.
  const dataToPublish = (edits && typeof edits === 'object' && submission.data && typeof submission.data === 'object')
    ? { ...(submission.data as Record<string, unknown>), ...edits }
    : submission.data;
  const published = submission.type === 'debate' ? await loadPublishedTaxonomyIds() : undefined; // t/1832
  const sanitized = sanitizeForCommunity(dataToPublish, submission.submittedBy, submission.type, published) as { id: string; public_additions_degraded?: unknown };
  if (sanitized.public_additions_degraded !== undefined) warnDegradedApproval(submissionId, sanitized.id, sanitized.public_additions_degraded);
  if (submission.type === 'debate') await attachPublishedLeadImage(sanitized, submission.data, submission.submittedBy); // t/2248: from the submission, not the edits
  const { dir, prefix } = submissionDirAndPrefix(submission.type);

  await backend.writeFile(
    path.join(dir, `${prefix}${sanitized.id}.json`),
    JSON.stringify(sanitized, null, 2),
  );

  // Invalidate the listing index so the published item appears immediately on the next list call (t/4611).
  // The index caches directory contents + version; without this, listViaIndex serves the stale cached copy
  // that was built before the item was written, so the newly approved item doesn't appear until the cache TTL expires.
  await invalidateListingIndex(backend, dir);

  // Update submission status
  submission.status = 'approved';
  await backend.writeFile(subPath, JSON.stringify(submission, null, 2));

  log.server.info({ submissionId, communityId: sanitized.id, type: submission.type }, 'Community submission approved');

  if (submission.type === 'oped') {
    await autoShareApprovedOped(sanitized.id, submission.submittedBy);
  }

  return { communityId: sanitized.id };
}

export async function rejectSubmission(submissionId: string, reason?: string): Promise<void> {
  assertSafeId(submissionId, 'submission id'); // t/850: defense-in-depth parity with sibling fns
  const backend = getUserContentBackend();
  const subPath = path.join(submissionsDir(), `sub-${submissionId}.json`);
  const raw = await backend.readFile(subPath);
  if (!raw) throw Object.assign(new Error('Submission not found'), { statusCode: 404 });

  const submission = JSON.parse(raw) as Submission;
  if (submission.status !== 'pending') throw Object.assign(new Error(`Submission already ${submission.status}`), { statusCode: 409 });

  submission.status = 'rejected';
  // Persist the admin's reason so it can surface in a "My Submissions" view (t/650 AC#6).
  if (reason) submission.rejectionReason = reason;
  await backend.writeFile(subPath, JSON.stringify(submission, null, 2));

  log.server.info({ submissionId, type: submission.type }, 'Community submission rejected');
}

export async function copyFromCommunity(type: CommunityType, communityId: string): Promise<{ newId: string }> {
  if (isAnonymousUser()) throw Object.assign(new Error('Anonymous users cannot copy community items'), { statusCode: 403 });

  const item = await loadCommunityItem(type, communityId);
  if (!item) throw Object.assign(new Error('Community item not found'), { statusCode: 404 });

  const copy = JSON.parse(JSON.stringify(item)) as Record<string, unknown>;
  copy.id = crypto.randomUUID();
  copy.copied_from_community = communityId; delete copy.lead_image; delete copy.lead_image_attempt; // t/2296: the image file stays with the community item
  copy.created_at = new Date().toISOString();
  copy.updated_at = new Date().toISOString();

  // Import into user's personal store via fileIO (which routes to user dir).
  // t/3650: exhaustive switch — same anti-silent-misfile guard as communityDirAndPrefix (this
  // chain's implicit `else` used to fall through to the oped/finalizeOpedSet branch).
  switch (type) {
    case 'chats': {
      const { saveChatSession } = await import('../storage/fileIO.js');
      await saveChatSession(copy);
      break;
    }
    case 'debates': {
      const { saveDebateSession } = await import('../storage/fileIO.js');
      await saveDebateSession(copy, 'community-fork');
      break;
    }
    case 'inquiries': {
      // t/3621: re-derive truncated/terminationReason from the copied result (deriveTruncation is
      // pure over calibration trust states) rather than trusting any stale value on the community
      // item — same "re-derive, don't trust a stored/submitted value" discipline as the submit path.
      const result = copy as unknown as InquiryResult;
      const { truncated, terminationReason } = deriveTruncation(result);
      const debateIdRaw = (copy as Record<string, unknown>).debateId;
      const summary: InquiryResultSummary = {
        jobId: copy.id as string,
        question: typeof result.request?.question === 'string' ? result.request.question : '',
        debateId: typeof debateIdRaw === 'string' && debateIdRaw.length > 0 ? debateIdRaw : null,
        truncated,
        terminationReason,
        createdAt: copy.created_at as string,
      };
      await saveInquiryResult(copy.id as string, result, summary);
      break;
    }
    case 'opeds': {
      // Draft: blocked on t/2572 (finalizeOpedSet) landing in storage/fileIO.ts
      const fileIO = await import('../storage/fileIO.js') as Record<string, unknown>;
      await (fileIO['finalizeOpedSet'] as (set: unknown) => Promise<void>)(copy);
      break;
    }
    default: assertNeverCommunityType(type);
  }

  return { newId: copy.id as string };
}

/** Parse a community item's stored JSON, tolerating a malformed file — a removal
 *  must still succeed, so an unparseable body is recorded and treated as empty. */
function parseRemovalItem(raw: string): Record<string, unknown> {
  try { return JSON.parse(raw) as Record<string, unknown>; }
  catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Removing community item with unparseable JSON',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return {};
  }
}

/** Best-effort human-readable title for a removal audit record, across all four
 *  community item shapes (chat/debate title, oped/debate topic, inquiry question). */
function removalAuditTitle(item: Record<string, unknown>): string {
  const topic = item.topic as { final?: string; original?: string } | string | undefined;
  const question = (item.request as { question?: unknown } | undefined)?.question;
  return (item.title as string)
    || (typeof topic === 'object' ? (topic.final || topic.original) : topic)
    || (typeof topic === 'string' ? topic : undefined)
    || (typeof question === 'string' ? question : undefined)
    || 'Untitled';
}

/** t/3650: singular audit-type label per plural community type — exhaustive, same guard as
 *  communityDirAndPrefix (used to be a ternary chain whose implicit else defaulted to 'oped'). */
function communityAuditType(type: CommunityType): 'chat' | 'debate' | 'oped' | 'inquiry' {
  switch (type) {
    case 'chats': return 'chat';
    case 'debates': return 'debate';
    case 'opeds': return 'oped';
    case 'inquiries': return 'inquiry';
    default: return assertNeverCommunityType(type);
  }
}

/** Build the audit record captured before a community item is hard-deleted (t/748). */
function buildRemovalAudit(
  id: string,
  type: CommunityType,
  item: Record<string, unknown>,
  removedBy: string,
  reason?: string,
): Record<string, unknown> {
  const meta = (item.community_metadata && typeof item.community_metadata === 'object')
    ? item.community_metadata as Record<string, unknown> : {};
  const auditType = communityAuditType(type);
  return {
    id,
    type: auditType,
    title: removalAuditTitle(item),
    submitted_by: communityItemOwnerKey({ community_metadata: meta }, id),
    removed_by: removedBy,
    removed_at: new Date().toISOString(),
    reason: reason ?? null,
  };
}

/** Drop the cached listing index so a removed item disappears immediately;
 *  best-effort (the count-staleness check self-heals it on the next list). */
async function invalidateListingIndex(backend: StorageBackend, dir: string): Promise<void> {
  try {
    await backend.deleteFile(path.join(dir, COMMUNITY_INDEX_FILE));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: 'Failed to clear community listing index after removal (self-heals on next list)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/**
 * Admin hard-delete of a published community item (t/748). Captures an audit
 * record (community/_removals/rem-{uuid}.json), removes the published file, and
 * clears the cached listing index so the item disappears promptly (the count
 * staleness check would also self-heal it on the next list). The route is the
 * admin gate; callers must already be authorized.
 */
export async function removeCommunityItem(
  type: CommunityType,
  id: string,
  reason?: string,
): Promise<void> {
  assertSafeId(id, 'community id'); // block path traversal
  const backend = getUserContentBackend();
  const { dir, prefix } = communityDirAndPrefix(type);
  const filePath = path.join(dir, `${prefix}${id}.json`);

  const raw = await backend.readFile(filePath);
  if (raw === null) throw Object.assign(new Error('Community item not found'), { statusCode: 404 });

  // Capture metadata for the audit record before deleting. Tolerate a malformed
  // file — removal must still succeed.
  const item = parseRemovalItem(raw);
  const removedBy = getStorageUserId();

  // t/4894: revoke the op-ed's public share BEFORE deleting the published file, so an
  // admin-removed op-ed never keeps a live public link (previously only the unshare route
  // did this). Best-effort with a WARN — matches deleteOpedSet (t/4892): a failed revoke
  // still deletes the file rather than blocking the removal.
  if (type === 'opeds') {
    try {
      const removedShare = await revokeCommunityOpedShare(id);
      if (removedShare) await deletePublicCommunityOpEd(removedShare.shareId);
    } catch (err) {
      log.server.warn({ err, id }, 'Community op-ed share revoke failed during removal — public link may remain live (t/4894)');
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'community', level: 'warn',
        message: 'Community op-ed share revoke failed during removal',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
  }

  // Hard delete the file, then write the audit record (a completed removal), then invalidate the cached listing index.
  await backend.deleteFile(filePath);
  if (type === 'debates') await removeCommunityLeadImages(backend, dir, id); // t/2248: the image goes with the debate

  await backend.writeFile(
    path.join(removalsDir(), `rem-${crypto.randomUUID()}.json`),
    JSON.stringify(buildRemovalAudit(id, type, item, removedBy, reason), null, 2),
  );

  // Invalidate the listing index so the removed item drops out immediately.
  await invalidateListingIndex(backend, dir);

  log.server.info({ id, type, removedBy }, 'Community item removed');
}

export interface RenameCommunityItemOptions {
  /** Actor's stableId (`github:<id>` / `aad:<tid>-<oid>`), never a display name or email.
   *  Required: t/4894 TL condition — no audit record without an actor. */
  by: string;
  reason?: string;
}

/** Bounded CAS retry count for a rename's published-file write (t/4894 TL condition 3) — same
 *  shape as the registry CAS loop in chatShareStore.ts: re-read + retry on a lost race, never
 *  silently drop one of two concurrent writers. */
const RENAME_CAS_MAX_ATTEMPTS = 3;

/**
 * Admin rename of a published community item's display field, with an audit record (t/4894).
 *
 * Ordering is load-bearing (TL t/4894#2 condition 2): the audit record is written BEFORE the
 * published file is touched, so there is never an unaudited admin change. If the audit write
 * fails, the rename is refused outright (file unchanged). If the audit write succeeds but the
 * rename itself doesn't land after CAS retries, a SECOND audit record is written with
 * `outcome: 'failed'` (referencing the first) — the trail never claims a rename that didn't
 * happen, and the original attempt record is left in place rather than mutated.
 *
 * The published-file update uses `baseSha`-conditional writes with a bounded retry (TL
 * condition 3): two concurrent admin renames never silently lose one — the last write wins,
 * and both attempts are audited.
 */
/** Validates and normalizes the rename inputs, throwing ActionableError on either failure.
 *  Split out of renameCommunityItem to keep its complexity under budget. */
function validateRenameInputs(title: string, opts: RenameCommunityItemOptions): { by: string; newTitle: string } {
  const by = opts.by?.trim();
  if (!by) {
    throw new ActionableError({
      goal: 'Rename a community item',
      problem: 'No actor (`by`) was provided — an admin rename must be audited to a stableId',
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Pass the authenticated admin\'s stableId (e.g. github:<id>) as `by`'],
    });
  }
  const newTitle = title.trim();
  if (!newTitle || newTitle.length > 200) {
    throw new ActionableError({
      goal: 'Rename a community item',
      problem: `Title must be 1-200 characters after trimming (got ${newTitle.length} characters)`,
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Provide a non-empty title of at most 200 characters'],
    });
  }
  return { by, newTitle };
}

type RenameAuditRecord = {
  id: string; type: CommunityType; by: string; at: string; from: string | null; to: string; reason: string | null;
};

/** Writes one audit record to community/_edits/. Throws ActionableError on failure — split out
 *  so both the initial (load-bearing) write and the failure follow-up share the same error shape. */
async function writeRenameAuditRecord(
  backend: StorageBackend, record: RenameAuditRecord & { outcome?: 'failed'; relatedEdit?: string }, editId: string,
): Promise<void> {
  try {
    await backend.writeFile(path.join(editsDir(), `edit-${editId}.json`), JSON.stringify(record, null, 2));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'error',
      message: 'Community rename audit record write failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw new ActionableError({
      goal: 'Rename a community item',
      problem: `Audit record write failed — refusing to rename without an audit trail: ${String(err)}`,
      location: 'community.ts -> renameCommunityItem',
      nextSteps: ['Retry the rename', 'Check storage backend health'],
      innerError: err,
    });
  }
}

/** The CAS retry loop for a rename's published-file write (TL condition 3), split out of
 *  renameCommunityItem to keep its complexity under budget. Returns `{ok: true}` once the
 *  write lands, or `{ok: false, lastErr}` once retries are exhausted or a non-conflict error
 *  occurs — the caller decides what to do with a failure (write the follow-up audit record). */
async function casRenameWrite(
  backend: StorageBackend, filePath: string, field: 'title' | 'topic' | 'short_title', newTitle: string,
  initial: { content: string; version: string },
): Promise<{ ok: true } | { ok: false; lastErr: unknown }> {
  let current = initial;
  for (let attempt = 0; attempt < RENAME_CAS_MAX_ATTEMPTS; attempt++) {
    const item = JSON.parse(current.content) as Record<string, unknown>;
    applyRenameField(item, field, newTitle);
    try {
      await backend.writeFile(filePath, JSON.stringify(item, null, 2), { baseSha: current.version });
      return { ok: true };
    } catch (err) {
      if ((err as { code?: string }).code !== 'WRITE_CONFLICT') {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'community', level: 'error',
          message: 'Community rename write failed (not a CAS conflict)',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        return { ok: false, lastErr: err };
      }
      const retry = await readCommunityFileWithVersion(backend, filePath);
      if (!retry) {
        const lastErr = Object.assign(new Error('Community item disappeared during rename retry'), { statusCode: 404 });
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'community', level: 'warn',
          message: 'Community rename retry found the item gone',
          error: { name: lastErr.name, message: lastErr.message, stack: lastErr.stack },
        });
        return { ok: false, lastErr };
      }
      current = retry;
    }
  }
  return { ok: false, lastErr: new Error(`CAS retries exhausted after ${RENAME_CAS_MAX_ATTEMPTS} attempts`) };
}

/**
 * t/4894 follow-up (TL t/4894#4): after a successful admin rename of a shared community
 * Op-Ed, refresh its EXISTING public share in place, using the same projection as
 * publishing (`writePublicCommunityOpEd`) — so the public copy doesn't keep showing the
 * old topic at the same link. Never mints a share for an item that wasn't already shared
 * (checks the registry first, same as mintAndProjectCommunityOpEd, but without its
 * mint-on-absence branch). Best-effort: a refresh failure is WARN-logged and does not
 * fail the rename — the admin's rename to the published item already succeeded.
 */
async function refreshCommunityOpedShareIfShared(id: string): Promise<void> {
  try {
    const existing = await getCommunityOpedShareEntry(id);
    if (!existing) return; // never shared — never create one here
    const lookup = await getCommunityOpEd(id);
    if (!lookup.found) {
      // Defensive: the rename that triggers this just wrote the item, so this "shouldn't"
      // happen — but if it does, the public copy silently goes stale with no trace, which is
      // exactly the bug class this follow-up exists to close. WARN rather than return quietly.
      log.server.warn({ id, reason: lookup.reason }, 'Could not re-read a just-renamed community op-ed to refresh its public share (best-effort)');
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'community', level: 'warn',
        message: `Could not re-read community op-ed ${id} to refresh its public share after rename — the public copy may show the old topic`,
        error: { name: 'Error', message: `getCommunityOpEd: ${lookup.reason}`, stack: undefined },
      });
      return;
    }
    await writePublicCommunityOpEd(lookup.item as unknown as CommunityOpEdItem, existing.shareId);
  } catch (err) {
    log.server.warn({ id, err }, 'Failed to refresh the public share for a renamed community op-ed (best-effort)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn',
      message: `Failed to refresh the public share for renamed community op-ed ${id} — the public copy may show the old topic until the next refresh`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

export async function renameCommunityItem(
  type: CommunityType,
  id: string,
  title: string,
  opts: RenameCommunityItemOptions,
): Promise<void> {
  assertSafeId(id, 'community id'); // block path traversal
  const { by, newTitle } = validateRenameInputs(title, opts);

  const backend = getUserContentBackend();
  const { dir, prefix } = communityDirAndPrefix(type);
  const filePath = path.join(dir, `${prefix}${id}.json`);
  const field = renameFieldFor(type);

  const initial = await readCommunityFileWithVersion(backend, filePath);
  if (!initial) throw Object.assign(new Error('Community item not found'), { statusCode: 404 });
  const initialItem = JSON.parse(initial.content) as Record<string, unknown>;
  const fromValue = typeof initialItem[field] === 'string' ? initialItem[field] as string : null;

  const editId = crypto.randomUUID();
  const auditRecord: RenameAuditRecord = {
    id, type, by, at: new Date().toISOString(), from: fromValue, to: newTitle, reason: opts.reason ?? null,
  };

  // Audit FIRST — before any mutation of the published file (TL condition 2).
  await writeRenameAuditRecord(backend, auditRecord, editId);

  const result = await casRenameWrite(backend, filePath, field, newTitle, initial);
  if (result.ok) {
    await invalidateListingIndex(backend, dir);
    log.server.info({ id, type, by }, 'Community item renamed');
    if (type === 'opeds') await refreshCommunityOpedShareIfShared(id); // t/4894 follow-up
    return;
  }

  // The rename never landed after the audit record was already written. Leave that record in
  // place (it documents the attempt) and write a second one marking the failure, so the trail
  // never implies a rename that didn't happen (TL condition 2, "either is fine, but say which" —
  // this picks the second-record option). Best-effort: a failure here is already WARN-recorded
  // inside writeRenameAuditRecord's own catch and must not mask the real error below.
  await writeRenameAuditRecord(
    backend, { ...auditRecord, outcome: 'failed', relatedEdit: editId }, crypto.randomUUID(),
  ).catch(() => { /* best-effort follow-up record; the ActionableError below is the one that matters */ });

  throw new ActionableError({
    goal: 'Rename a community item',
    problem: `Rename did not land after ${RENAME_CAS_MAX_ATTEMPTS} attempts: ${String(result.lastErr)}`,
    location: 'community.ts -> renameCommunityItem',
    nextSteps: ['Retry the rename', 'If persistent, check for concurrent writers or storage backend health'],
    innerError: result.lastErr,
  });
}
