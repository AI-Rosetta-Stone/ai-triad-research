// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3052 (D-262: b): where a community debate's published diagnostics live. They sit beside the item as
 * `debate-<communityId>-diagnostics.json` (they are megabytes, so never inside it), are written only on a
 * publisher's explicit acknowledgement, and go when the debate is removed. A read requires the item to
 * exist, so a sibling left behind by a failed delete is never served.
 */

import fs from 'fs';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { assertSafeId } from '../storage/fileIO.js';
import { isHostedAnonymousRequest } from '../security/userContext.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import type { DiagnosticsStatus } from './communityDiagnostics.js';
import { runDiagnosticsJob, type DiagnosticsJob, type DiagnosticsResult } from './communityDiagnosticsWorker.js';
import { communityStoreScope, type CommunityStoreScope } from './communityTopicStore.js';
import { isCommunitySidecarId } from './debateItemFile.js';
import { sanitizeForCommunity } from './communityProjection.js';
import { loadPublishedTaxonomyIds } from './publishedTaxonomyIds.js';
import type { Submission } from './communityTypes.js';

export type { DiagnosticsStatus };

/** t/3051#5: above this a debate publishes without diagnostics. */
export const MAX_DIAGNOSTICS_BYTES = 25 * 1024 * 1024;

export const diagnosticsFileName = (communityId: string): string => `debate-${communityId}-diagnostics.json`;

/** The consent to store on a submission. Only the boolean `true` counts (t/3051#8.F), only for a debate, and only from a signed-in publisher (t/3051#6.5). */
export function diagnosticsConsent(type: Submission['type'], ack: unknown): { publishDiagnosticsAck?: true } {
  return type === 'debate' && ack === true && !isHostedAnonymousRequest() ? { publishDiagnosticsAck: true } : {};
}

/** What approval would do with this submission's diagnostics; undefined for anything but a debate. Never fails the submit. */
export async function expectedDiagnosticsStatus(submission: Submission, topic: TopicContext): Promise<DiagnosticsStatus | undefined> {
  if (submission.type !== 'debate') return undefined;
  if (!submission.publishDiagnosticsAck) return 'not_published';
  try {
    const item = sanitizeForCommunity(submission.data, submission.submittedBy, submission.type, topic, await loadPublishedTaxonomyIds(topic));
    return (await prepareDiagnostics(submission.data, item)).status;
  } catch (err) {
    log.server.warn({ err, submissionId: submission.id }, 'Community submit: could not tell whether diagnostics will publish (t/3052)');
    return 'not_published';
  }
}

/** At approval, BEFORE the item is written, so the status it carries is what really happened. Debates only. */
export async function attachDiagnostics(scope: Pick<CommunityStoreScope, 'backend' | 'file'>, item: { id: string; diagnostics_status?: DiagnosticsStatus; evidence_counts?: Record<string, number> }, submission: Submission): Promise<DiagnosticsStatus | undefined> {
  delete item.evidence_counts; // t/3219: set here only, never from input
  if (submission.type !== 'debate') return undefined;
  const { status, evidenceCounts } = await publishDiagnostics(scope, item.id, submission, item);
  item.diagnostics_status = status;
  if (evidenceCounts) item.evidence_counts = evidenceCounts;
  return status;
}

function transcriptIds(item: unknown): Set<string> {
  const transcript = (item as { transcript?: unknown } | null)?.transcript;
  return new Set((Array.isArray(transcript) ? transcript : [])
    .map(e => (e as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string'));
}

const WORKER_TIMEOUT_MS = 60_000;

/** One short-lived worker per publish (a rare operation). Run from TypeScript sources (tests), where
 *  there is no compiled worker to start, it runs inline and says so. */
function runOffThread(job: DiagnosticsJob): Promise<DiagnosticsResult | null> {
  const entry = new URL('./communityDiagnosticsWorker.js', import.meta.url);
  if (!fs.existsSync(fileURLToPath(entry))) {
    log.server.warn('Community diagnostics: no compiled worker beside this module; building on the main thread (t/3052)');
    return Promise.resolve(runDiagnosticsJob(job));
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, { workerData: { communityDiagnostics: true } });
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error(`diagnostics worker gave no result in ${WORKER_TIMEOUT_MS} ms`)); }, WORKER_TIMEOUT_MS);
    const done = (fn: () => void): void => { clearTimeout(timer); void worker.terminate(); fn(); };
    worker.once('message', (result: DiagnosticsResult | null) => done(() => resolve(result)));
    worker.once('error', (err) => done(() => reject(err)));
    worker.once('exit', (code) => done(() => reject(new Error(`diagnostics worker exited with code ${code} before answering`))));
    worker.postMessage(job);
  });
}

/** The bytes that would be published for this debate, or why there are none. */
export async function prepareDiagnostics(submitted: unknown, publishedItem: unknown): Promise<{ status: DiagnosticsStatus; text?: string; evidenceCounts?: Record<string, number> }> {
  const built = await runOffThread({ submitted, publishedEntryIds: [...transcriptIds(publishedItem)] });
  if (!built) return { status: 'not_published' };
  const { text } = built;
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_DIAGNOSTICS_BYTES) {
    log.server.warn({ bytes, cap: MAX_DIAGNOSTICS_BYTES }, 'Community debate diagnostics exceed the cap; publishing without them (t/3052)');
    return { status: 'over_cap' };
  }
  // The count only: never the matched values.
  if (built.redactions > 0) log.server.warn({ redactions: built.redactions }, 'Community debate diagnostics: secrets or personal data redacted (t/3052)');
  return { status: 'published', text, evidenceCounts: built.evidenceCounts };
}

/** At approval: write the sibling file if the publisher acknowledged, and say what happened. A failed write never blocks the publish. */
export async function publishDiagnostics(
  scope: Pick<CommunityStoreScope, 'backend' | 'file'>, communityId: string, submission: Submission, publishedItem: unknown,
): Promise<{ status: DiagnosticsStatus; evidenceCounts?: Record<string, number> }> {
  if (submission.publishDiagnosticsAck !== true) return { status: 'not_published' };
  try {
    const { status, text, evidenceCounts } = await prepareDiagnostics(submission.data, publishedItem);
    if (text !== undefined) await scope.backend.writeFile(scope.file(diagnosticsFileName(communityId)), text);
    return { status, evidenceCounts };
  } catch (err) {
    log.server.warn({ err, communityId }, 'Community debate published without its diagnostics: preparing or writing them failed (t/3052)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community', level: 'warn', message: 'Community debate diagnostics publish failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { status: 'not_published' };
  }
}

/** With the debate's removal. Best effort: a failure is recorded, and the orphan is unreadable (see the file header). */
export async function removePublishedDiagnostics(scope: Pick<CommunityStoreScope, 'backend' | 'file'>, communityId: string): Promise<void> {
  try {
    await scope.backend.deleteFile(scope.file(diagnosticsFileName(communityId)), { intent: 'user-delete', source: 'removePublishedDiagnostics' });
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
  const queue = communityStoreScope(topic.id, '_submissions');
  const raw = await queue.backend.readFile(queue.file(`sub-${submissionId}.json`));
  if (!raw) return null;
  const submission = JSON.parse(raw) as Submission;
  if (submission.type !== 'debate' || submission.publishDiagnosticsAck !== true) return null;
  const item = sanitizeForCommunity(submission.data, submission.submittedBy, 'debate', topic, await loadPublishedTaxonomyIds(topic));
  return (await prepareDiagnostics(submission.data, item)).text ?? null;
}
