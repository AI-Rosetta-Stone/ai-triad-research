// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2469 (t/2466): a debate that came FROM the community is not submitted to it again. A personal copy of a community debate (copyFromCommunity) gets a new
 * id and carries `copied_from_community` = the community id; the id-based duplicate check (t/1204) never sees it, so a re-share published the same debate twice.
 *
 * The check is keyed on the debate's community ORIGIN: `copied_from_community` in the submission body, or, when the body has none, the one on the submitter's own STORED
 * copy of this debate (a client that drops the field from its body does not get past it). The submission is refused with 409 `already_published` when that community
 * item still exists; nothing is written. An origin that no longer exists (the item was removed) is not "already published": the submission goes on.
 * An unreadable stored copy or an unsafe origin never blocks (fail open, WARN), as the id check does.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { debatesScopeOfUser } from '../storage/debateStore.js';
import { assertSafeId } from '../storage/fileIO.js';
import { communityStoreScope } from './communityTopicStore.js';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const originOf = (d: unknown): string | undefined => (isRec(d) && typeof d.copied_from_community === 'string' && d.copied_from_community !== '' ? d.copied_from_community : undefined);

/** The community id this debate was copied from: from the body, else from the submitter's stored copy of it; undefined when it has none or cannot be read. */
async function communityOriginOf(data: Record<string, unknown>, submittedBy: string): Promise<string | undefined> {
  const fromBody = originOf(data);
  if (fromBody !== undefined || typeof data.id !== 'string' || data.id === '') return fromBody;
  try {
    assertSafeId(data.id, 'debate id');
    const scope = debatesScopeOfUser(submittedBy); // t/2961: the request topic's folder and backend
    const raw = await scope.backend.readFile(scope.join(`debate-${data.id}.json`));
    return raw === null ? undefined : originOf(JSON.parse(raw));
  } catch (err) {
    log.server.warn({ err: (err as Error)?.name }, 'Community re-share check could not read the submitter\'s stored debate; continuing (t/2469)'); // an anonymous submitter or a damaged file
    return undefined;
  }
}

/** Throws 409 `already_published` when a debate submission's community origin is still a published community debate. No-op for any other type. */
export async function assertNotCommunityReshare(type: string, data: unknown, submittedBy: string, topicId: string): Promise<void> {
  if (type !== 'debate' || !isRec(data)) return;
  const origin = await communityOriginOf(data, submittedBy);
  if (origin === undefined) return;
  let exists: boolean;
  try {
    assertSafeId(origin, 'community id');
    const published = communityStoreScope(topicId, 'debates'); // t/2176: the origin is looked up in this topic only
    exists = await published.backend.readFile(published.file(`debate-${origin}.json`)) !== null;
  } catch (err) {
    log.server.warn({ err: (err as Error)?.name }, 'Community re-share check could not read the origin item; continuing (t/2469)');
    return;
  }
  if (!exists) return;
  log.server.info({ originCommunityId: origin.slice(0, 80) }, 'Community submission refused: the debate was copied from a published community debate (t/2469)');
  throw Object.assign(new ActionableError({
    goal: 'Submit a debate to the community',
    problem: 'This debate is a copy of a debate that is already published in the community',
    location: 'community.submitToCommunity (t/2469)',
    nextSteps: ['Open the existing community debate instead', 'To share your own take, start a new debate and submit that'],
  }), { statusCode: 409, code: 'already_published' });
}
