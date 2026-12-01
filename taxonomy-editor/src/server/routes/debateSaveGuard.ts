// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/927 (t/925, TL p/16#556, Diagnostics p/324#8): two small things about PUT /api/debates (a personal save).
//  1. The server-side backstop for t/925: a community debate being VIEWED must never be written into the viewer's own
//     store. A community item carries `community_metadata`; an intentional copy (copyFromCommunity) also carries
//     `copied_from_community`. A personal PUT with the first and not the second is refused: 409, one WARN, no write. The main
//     fix is the client guard in DebateWorkspace; this stops a client that doesn't have it.
//  2. One `Debate session saved` line for an ANONYMOUS save too (debate id, bytes, backend). The signed-in path logs it in
//     storage/debateStore.ts; the anonymous path returns early there, so triage could not tell which debate an anonymous
//     save carried. Never the principal, storage id, session id or IP.

import type http from 'http';
import { log } from '../logger.js';
import { isAnonymousUser } from '../security/userContext.js';

/** The raw request bytes, stashed by server.ts's body reader (also what the webhook HMAC reads). */
type RawBodyReq = http.IncomingMessage & { __rawBody?: string };

/** True for a personal-save body that carries `community_metadata` but not `copied_from_community`. */
export function isCommunityDebateInPersonalPut(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const b = body as { community_metadata?: unknown; copied_from_community?: unknown };
  return b.community_metadata !== undefined && b.community_metadata !== null && !b.copied_from_community;
}

/** 409 + one WARN, nothing written. True once written, so the caller returns. */
export function refuseCommunityDebatePut(res: http.ServerResponse, debateId: string | undefined): void {
  log.server.warn({
    component: 'debates', reason: 'community_debate_personal_put', debateId: debateId ?? null,
    userClass: isAnonymousUser() ? 'anonymous' : 'signed-in',
  }, 'PUT /api/debates refused: the body is a community debate (community_metadata) without copied_from_community; nothing was written (t/925)');
  res.writeHead(409, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: 'community_debate_not_savable',
    message: 'A community debate cannot be saved into your own debates. Use Copy to make your own copy.',
  }));
}

/** `Debate session saved` for an anonymous save (the signed-in path logs its own, with the blob key). */
export function logAnonDebateSave(req: http.IncomingMessage, debateId: string | undefined): void {
  if (!isAnonymousUser()) return;
  log.server.info({
    caller: 'PUT /api/debates', debateId: debateId ?? null, bytes: (req as RawBodyReq).__rawBody?.length ?? null, backend: 'anonymous-session-store',
  }, 'Debate session saved');
}
