// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import crypto from 'crypto';
import { getUserContentBackend, assertSafeId } from '../storage/fileIO.js';
import { getStorageUserId, isAnonymousUser } from '../security/userContext.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import path from 'path';
import { getConfig } from '../runtimeConfig.js';
import { assertNotDuplicateSubmission, assertNotCommunityReshare, sourceIdOf } from './duplicateSubmission.js'; // t/2469: the re-share check is re-exported from there
import { loadPublishedTaxonomyIds } from './publishedTaxonomyIds.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { warnDegradedApproval } from './debatePublicAdditions.js';
import { loadInquiryResult, listInquiryResults, saveInquiryResult, type InquiryResultSummary } from '../storage/inquiryResultStore.js';
import { deriveTruncation, type InquiryResult } from '../../../../lib/inquiry/index.js';
import { attachPublishedLeadImage } from './communityLeadImage.js'; // t/2248
import type { Submission, CommunityType } from './communityTypes.js';
import { acceptsDiagnosticsAck, publishDiagnostics, prepareDiagnostics, type DiagnosticsStatus } from './communityDiagnosticsStore.js'; // t/3052
import { communityChatsDir, communityDebatesDir, communityOpedsDir, communityInquiriesDir, submissionsDir } from './communityPaths.js';
import { assertNeverCommunityType, mintAndProjectCommunityOpEd, loadCommunityItem } from './communityRead.js';
import { isAdmin } from './communityAdmin.js';
import { sanitizeForCommunity } from './communityProjection.js';
import { invalidateListingIndex } from './communityRemoval.js';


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

/** What approval would do with this submission's diagnostics. Never fails the submit. */
async function expectedDiagnosticsStatus(submission: Submission, topic: TopicContext): Promise<DiagnosticsStatus> {
  if (!submission.publishDiagnosticsAck) return 'not_published';
  try {
    const item = sanitizeForCommunity(submission.data, submission.submittedBy, submission.type, topic, await loadPublishedTaxonomyIds(topic));
    return (await prepareDiagnostics(submission.data, item)).status;
  } catch (err) {
    log.server.warn({ err, submissionId: submission.id }, 'Community submit: could not tell whether diagnostics will publish (t/3052)');
    return 'not_published';
  }
}

export async function submitToCommunity(type: 'chat' | 'debate' | 'oped' | 'inquiry', itemData: unknown, note: string | undefined, topic: TopicContext, opts?: { publishDiagnosticsAck?: unknown }): Promise<{ submissionId: string; diagnostics_status?: DiagnosticsStatus }> {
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
    ...(type === 'debate' && acceptsDiagnosticsAck(opts?.publishDiagnosticsAck) ? { publishDiagnosticsAck: true as const } : {}),
  };

  // t/700: community submissions live in Azure Blob (no git branches), so the
  // ref:'main' overlay-bypass that was needed on the GitHub backend (t/694) is gone.
  await backend.writeFile(
    path.join(dir, `sub-${submissionId}.json`),
    JSON.stringify(submission, null, 2),
  );

  log.server.info({ submissionId, type, userId }, 'Community submission created');

  // t/3052: tell the publisher now whether their diagnostics will go out (`published` = on approval).
  let diagnosticsStatus: DiagnosticsStatus | undefined = type === 'debate' ? await expectedDiagnosticsStatus(submission, topic) : undefined;

  // Admin submissions are auto-approved — skip the pending queue.
  if (isAdmin()) {
    const approved = await approveSubmission(submissionId, undefined, topic);
    diagnosticsStatus = approved.diagnostics_status ?? diagnosticsStatus;
    log.server.info({ submissionId, type, userId }, 'Admin submission auto-approved');
  }

  return { submissionId, ...(diagnosticsStatus ? { diagnostics_status: diagnosticsStatus } : {}) };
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
  edits: Record<string, unknown> | undefined,
  topic: TopicContext,
): Promise<{ communityId: string; diagnostics_status?: DiagnosticsStatus }> {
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
  const published = submission.type === 'debate' ? await loadPublishedTaxonomyIds(topic) : undefined; // t/1832
  const sanitized = sanitizeForCommunity(dataToPublish, submission.submittedBy, submission.type, topic, published) as { id: string; public_additions_degraded?: unknown };
  if (sanitized.public_additions_degraded !== undefined) warnDegradedApproval(submissionId, sanitized.id, sanitized.public_additions_degraded);
  if (submission.type === 'debate') await attachPublishedLeadImage(sanitized, submission.data, submission.submittedBy, topic.id); // t/2248: from the submission, not the edits
  const { dir, prefix } = submissionDirAndPrefix(submission.type);
  // t/3052: before the item, so the status it carries is what really happened.
  const diagnosticsStatus = submission.type === 'debate' ? await publishDiagnostics(backend, dir, sanitized.id, submission, sanitized) : undefined;
  if (diagnosticsStatus) (sanitized as { diagnostics_status?: DiagnosticsStatus }).diagnostics_status = diagnosticsStatus;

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

export async function copyFromCommunity(type: CommunityType, communityId: string, topic: TopicContext): Promise<{ newId: string }> {
  if (isAnonymousUser()) throw Object.assign(new Error('Anonymous users cannot copy community items'), { statusCode: 403 });

  const item = await loadCommunityItem(type, communityId, topic);
  if (!item) throw Object.assign(new Error('Community item not found'), { statusCode: 404 });

  const copy = JSON.parse(JSON.stringify(item)) as Record<string, unknown>;
  copy.id = crypto.randomUUID();
  copy.copied_from_community = communityId; delete copy.lead_image; delete copy.diagnostics_status; delete copy.lead_image_attempt; // t/2296: the image file stays with the community item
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
