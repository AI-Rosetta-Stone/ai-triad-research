// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1204: a submission whose source is already a community item, or already has a pending or approved submission,
 * is refused with 409 (this is how one debate was listed twice). A rejected submission does not count: the
 * submitter may fix it and try again.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';

export interface SubmissionKey { type: string; originalId: unknown; status: string }

/** The existing pending or approved submission of the same type and source id, if any. */
export function findDuplicateSubmission(subs: SubmissionKey[], type: string, originalId: string): SubmissionKey | undefined {
  return subs.find(s => s.type === type && s.originalId === originalId && (s.status === 'pending' || s.status === 'approved'));
}

export function duplicateSubmissionError(reason: 'already-community-item' | 'already-submitted', type: string): Error {
  const problem = reason === 'already-community-item'
    ? `This ${type} is already a community item`
    : `This ${type} already has a pending or approved community submission`;
  return Object.assign(new ActionableError({
    goal: 'Submit an item to the community',
    problem,
    location: 'community.submitToCommunity (t/1204)',
    nextSteps: ['Open the existing community item instead', 'If the earlier submission was rejected, submit again'],
  }), { statusCode: 409 });
}

/**
 * Throws 409 when `id` (the source item's id) already has a live submission of this type, or is already a
 * community item of this type. A read failure or an unsafe id never blocks a submission: the approve path
 * refuses an unsafe id later, and a failed read is logged.
 */
export async function assertNotDuplicateSubmission(
  subs: SubmissionKey[], type: string, id: unknown,
  itemPath: (id: string) => string,
  readFile: (path: string) => Promise<string | null>,
  assertSafeId: (id: string, label: string) => void,
): Promise<void> {
  if (typeof id !== 'string' || !id) return;
  if (findDuplicateSubmission(subs, type, id)) throw duplicateSubmissionError('already-submitted', type);
  try {
    assertSafeId(id, 'community id');
    if (await readFile(itemPath(id)) !== null) throw duplicateSubmissionError('already-community-item', type);
  } catch (err) {
    if ((err as { statusCode?: number }).statusCode === 409) throw err;
    // Fail open, but never silently (t/1205, SO condition 1): the WARN names the source id (truncated) and the error.
    const sourceId = id.slice(0, 80);
    log.server.warn({ type, id: sourceId, err: (err as Error).message }, 'Community duplicate check could not read the item file; continuing (t/1204)');
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'community',
      level: 'warn',
      message: `Community duplicate check skipped (fail-open) for ${type} ${sourceId}`,
      error: { name: (err as Error).name ?? 'Error', message: (err as Error).message ?? String(err), stack: (err as Error).stack },
    });
  }
}
