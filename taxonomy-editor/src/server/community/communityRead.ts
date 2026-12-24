// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import { ActionableError } from '../../../../lib/debate/errors.js';
import { getUserContentBackend, assertSafeId } from '../storage/fileIO.js';
import { isCommunitySidecarId } from './debateItemFile.js';
import { communityStoreScope, defaultCommunityTopicId } from './communityTopicStore.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { log } from '../logger.js';
import path from 'path';
import { mintCommunityOpedShare, getCommunityOpedShareEntry } from './communityOpedShares.js';
import { communityItemOwnerKey } from './submitterPseudonym.js';
import { chatShortTitleFields, opEdListingTitleFields } from './argumentNetworkProjection.js';
import { loadPublishedTaxonomyIds } from './publishedTaxonomyIds.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { writePublicCommunityOpEd, type CommunityOpEdItem } from '../storage/communityOpedShareStore.js';
import { AppliedTagSchema, loadPovTagRegistry } from '../../../../lib/schema/povTags.js';
import type { OpEdCommunityEntry } from '../../../../lib/oped/types.js';
import { AI_POVERS } from '../../../../lib/debate/types.js';
import { campsFromTranscript, type DebateCamp } from '../../../../lib/debate/debateCamps.js';
import { listViaIndex, CHAT_INDEX_VERSION, DEBATE_INDEX_VERSION, OPED_INDEX_VERSION, INQUIRY_INDEX_VERSION } from './communityListingIndex.js';
import { communityChatsDir, communityDebatesDir, communityOpedsDir, communityInquiriesDir } from './communityPaths.js';
import { stripOriginalId, projectStoredForRead } from './communityProjection.js';
import { withoutTranscriptPolicyPositions } from './argumentNetworkProjection.js';
import type { CommunityType } from './communityTypes.js';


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

export async function listCommunityChats(topicId: string): Promise<unknown[]> {
  const items = await listViaIndex<CommunityChatEntry>({
    scope: communityStoreScope(topicId, 'chats'),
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

export async function listCommunityDebates(topicId: string): Promise<unknown[]> {
  const items = await listViaIndex<CommunityDebateEntry>({
    scope: communityStoreScope(topicId, 'debates'),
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

export async function listCommunityOpEds(topicId: string): Promise<unknown[]> {
  const items = await listViaIndex<CommunityOpEdEntry>({
    scope: communityStoreScope(topicId, 'opeds'),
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

export async function listCommunityInquiries(topicId: string): Promise<unknown[]> {
  const items = await listViaIndex<CommunityInquiryEntry>({
    scope: communityStoreScope(topicId, 'inquiries'),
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

export function assertNeverCommunityType(type: never): never {
  throw new Error(`Unhandled community type: ${String(type)}`);
}

/** t/4894: the display field an admin rename writes, per type (TL-specified: chats/debates/inquiries
 *  use `title`; opeds use `topic`). Same exhaustive-switch guard as communityDirAndPrefix. */
export function renameFieldFor(type: CommunityType): 'title' | 'topic' | 'short_title' {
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

export async function loadCommunityItem(type: CommunityType, id: string, topic: TopicContext): Promise<unknown | null> {
  assertSafeId(id, 'community id'); // block path traversal (M2)
  if (isCommunitySidecarId(id)) return null; // t/3052: a sibling file is not an item
  const { prefix } = communityDirAndPrefix(type);
  const scope = communityStoreScope(topic.id, type); // t/2176: the topic's own backend and names; the default topic is today's
  const raw = await scope.backend.readFile(scope.file(`${prefix}${id}.json`));
  if (!raw) return null;
  const published = type === 'debates' ? await loadPublishedTaxonomyIds(topic) : undefined; // t/1832: only a debate carries taxonomy references
  const parsed = projectStoredForRead(type, JSON.parse(raw) as Record<string, unknown>, published);
  // t/856: don't expose the pre-share private UUID in public responses.
  if (parsed.community_metadata) parsed.community_metadata = stripOriginalId(parsed.community_metadata);
  if (type === 'debates' && parsed.transcript !== undefined) parsed.transcript = withoutTranscriptPolicyPositions(parsed.transcript); // t/3259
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
export async function getCommunityOpEd(id: string, topicId: string): Promise<CommunityOpEdLookup> {
  assertSafeId(id, 'community oped id');
  const scope = communityStoreScope(topicId, 'opeds');
  const raw = await scope.backend.readFile(scope.file(`oped-${id}.json`));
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
export async function mintAndProjectCommunityOpEd(id: string, submittedBy: string, topicId: string): Promise<
  | { outcome: 'minted'; shareId: string }
  | { outcome: 'already-shared'; shareId: string }
  | { outcome: 'skipped'; reason: 'absent' | 'empty' | 'malformed' }
> {
  const lookup = await getCommunityOpEd(id, topicId);
  if (!lookup.found) return { outcome: 'skipped', reason: lookup.reason };

  const it = lookup.item as { topic?: unknown; opeds?: unknown };
  if (!it.topic || !Array.isArray(it.opeds) || it.opeds.length === 0) {
    return { outcome: 'skipped', reason: 'malformed' };
  }

  // t/2176, t/3087 (Security, #8454): public/opeds and its index name no topic and ignore the topic's reading rules, so only
  // the default topic is shared. Refused before the registry mint: an entry with no public copy would be a dead link.
  if (topicId !== defaultCommunityTopicId()) {
    throw Object.assign(new ActionableError({
      goal: `Share a community op-ed of topic '${topicId}' publicly`, problem: 'public share links are not yet available for this topic',
      location: 'server/community/communityRead.ts mintAndProjectCommunityOpEd', nextSteps: ['Share it once public links carry the topic (t/2176 PR 3)'],
      code: 'community_share_topic_unsupported',
    }), { statusCode: 409 });
  }

  const owner = communityItemOwnerKey(lookup.item, id) ?? submittedBy; // t/693: the stored owner key wins over a caller's display
  const alreadyShared = !!(await getCommunityOpedShareEntry(id, topicId));
  const shareId = await mintCommunityOpedShare(id, owner, topicId);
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
  const topicId = defaultCommunityTopicId();
  const items = await listCommunityOpEds(topicId) as { id: string }[]; // t/2176 PR 3 moves op-ed shares to the topic
  let minted = 0;
  let alreadyShared = 0;
  const skippedIds: string[] = [];

  for (const it of items) {
    const result = await mintAndProjectCommunityOpEd(it.id, '', topicId); // t/693: the mint reads the owner key from the stored item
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
