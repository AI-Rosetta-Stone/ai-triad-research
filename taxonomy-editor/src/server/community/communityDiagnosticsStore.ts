// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3052 (D-262: b): where a community debate's published diagnostics live. They sit beside the item as
 * `debate-<communityId>-diagnostics.json` (they are megabytes, so never inside it), are written only on a
 * publisher's explicit acknowledgement, and go when the debate is removed. A read requires the item to
 * exist, so a sibling left behind by a failed delete is never served.
 */

import path from 'path';
import { getUserContentBackend, assertSafeId } from '../storage/fileIO.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { isHostedAnonymousRequest } from '../security/userContext.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { buildPublishedDiagnostics } from './communityDiagnostics.js';
import { communityStoreScope } from './communityTopicStore.js';
import { isCommunitySidecarId } from './debateItemFile.js';
import { sanitizeForCommunity } from './communityProjection.js';
import { loadPublishedTaxonomyIds } from './publishedTaxonomyIds.js';
import { submissionsDir } from './communityPaths.js';
import type { Submission } from './communityTypes.js';

export type DiagnosticsStatus = 'published' | 'not_published' | 'over_cap';

/** t/3051#5: above this a debate publishes without diagnostics. */
export const MAX_DIAGNOSTICS_BYTES = 25 * 1024 * 1024;

export const diagnosticsFileName = (communityId: string): string => `debate-${communityId}-diagnostics.json`;

/** Only the boolean `true` is consent (t/3051#8.F), and only from a signed-in publisher (t/3051#6.5). */
export function acceptsDiagnosticsAck(ack: unknown): boolean {
  return ack === true && !isHostedAnonymousRequest();
}

function transcriptIds(item: unknown): Set<string> {
  const transcript = (item as { transcript?: unknown } | null)?.transcript;
  return new Set((Array.isArray(transcript) ? transcript : [])
    .map(e => (e as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string'));
}

/** The bytes that would be published for this debate, or why there are none. Never throws on the debate's content. */
export function prepareDiagnostics(submitted: unknown, publishedItem: unknown): { status: DiagnosticsStatus; text?: string } {
  const built = buildPublishedDiagnostics(submitted, transcriptIds(publishedItem));
  if (!built) return { status: 'not_published' };
  const text = JSON.stringify(built.document);
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_DIAGNOSTICS_BYTES) {
    log.server.warn({ bytes, cap: MAX_DIAGNOSTICS_BYTES }, 'Community debate diagnostics exceed the cap; publishing without them (t/3052)');
    return { status: 'over_cap' };
  }
  // The count only: never the matched values.
  if (built.redactions > 0) log.server.warn({ redactions: built.redactions }, 'Community debate diagnostics: secrets or personal data redacted (t/3052)');
  return { status: 'published', text };
}

/** At approval: write the sibling file if the publisher acknowledged, and say what happened. A failed write never blocks the publish. */
export async function publishDiagnostics(
  backend: StorageBackend, dir: string, communityId: string, submission: Submission, publishedItem: unknown,
): Promise<DiagnosticsStatus> {
  if (submission.publishDiagnosticsAck !== true) return 'not_published';
  try {
    const { status, text } = prepareDiagnostics(submission.data, publishedItem);
    if (text !== undefined) await backend.writeFile(path.join(dir, diagnosticsFileName(communityId)), text);
    return status;
  } catch (err) {
    log.server.warn({ err, communityId }, 'Community debate published without its diagnostics: preparing or writing them failed (t/3052)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn', message: 'Community debate diagnostics publish failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return 'not_published';
  }
}

/** With the debate's removal. Best effort: a failure is recorded, and the orphan is unreadable (see the file header). */
export async function removePublishedDiagnostics(backend: StorageBackend, dir: string, communityId: string): Promise<void> {
  try {
    await backend.deleteFile(path.join(dir, diagnosticsFileName(communityId)), { intent: 'user-delete', source: 'removePublishedDiagnostics' });
  } catch (err) {
    log.server.warn({ err, communityId }, 'Community debate removed but its diagnostics could not be deleted (t/3052)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn', message: 'Community debate diagnostics delete failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** The stored JSON text of an APPROVED item's diagnostics, unparsed (t/3051#6.4), or null when none are published. */
export async function readPublishedDiagnostics(communityId: string, topic: TopicContext): Promise<string | null> {
  assertSafeId(communityId, 'community id');
  if (isCommunitySidecarId(communityId)) return null;
  const scope = communityStoreScope(topic.id, 'debates');
  if (!await scope.backend.readFile(scope.file(`debate-${communityId}.json`))) return null;
  return await scope.backend.readFile(scope.file(diagnosticsFileName(communityId))) || null;
}

/**
 * For the reviewer of a PENDING submission (t/3051#6.6, #8.F): exactly what approval would publish,
 * or null when the submission carries none. The caller must already be an admin.
 */
export async function previewSubmissionDiagnostics(submissionId: string, topic: TopicContext): Promise<string | null> {
  assertSafeId(submissionId, 'submission id');
  const raw = await getUserContentBackend().readFile(path.join(submissionsDir(), `sub-${submissionId}.json`));
  if (!raw) return null;
  const submission = JSON.parse(raw) as Submission;
  if (submission.type !== 'debate' || submission.publishDiagnosticsAck !== true) return null;
  const item = sanitizeForCommunity(submission.data, submission.submittedBy, 'debate', topic, await loadPublishedTaxonomyIds(topic));
  return prepareDiagnostics(submission.data, item).text ?? null;
}
