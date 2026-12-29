// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3673: the hosted server refuses a submission without a session (401 `no_session`, t/2415). Do what the web
// client does: start an anonymous session and send once more.

import { session } from 'electron';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';

/** Its own persistent cookie jar, never the default session the app's windows use: it holds only the community
 *  server's session cookies, and `anon_session_id` survives a restart, so each installed copy keeps one identity. */
export const COMMUNITY_PARTITION = 'persist:community';

const MAX_REASON_LENGTH = 300;

/** POSTs `body` to `${base}/api/community/submit`, starting an anonymous session and resending once if the server
 *  asks for one. The 401 comes before the server stores anything, so the resend cannot submit twice.
 *  Nothing from the cookies or headers goes into an error or the flight recorder. */
export async function submitWithSession(base: string, body: string): Promise<Response> {
  const jar = session.fromPartition(COMMUNITY_PARTITION);
  // redirect: 'error' so a redirect can't carry the submission to another server.
  const post = (path: string, init: RequestInit = {}): Promise<Response> =>
    jar.fetch(`${base}${path}`, { ...init, method: 'POST', credentials: 'include', redirect: 'error' });
  const send = (): Promise<Response> =>
    post('/api/community/submit', { headers: { 'Content-Type': 'application/json' }, body });

  const first = await send();
  if (first.status !== 401) return first;
  // An unreadable body is not a no_session answer: the caller reports the 401 as it is.
  const refusal = await first.clone().json().catch(() => null) as { reason?: unknown } | null;
  if (refusal?.reason !== 'no_session') return first;

  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'community-session',
    level: 'warn',
    message: 'Community server asked for a session; starting an anonymous one and sending again',
  });
  const started = await post('/api/auth/anonymous');
  if (!started.ok) throw await sessionRefused(started);
  return send();
}

/** The renderer shows the message of a failed share as it is, so this is a plain sentence, not an ActionableError
 *  block (which would cross IPC as Goal/Location text). The full ActionableError goes to the flight recorder. */
async function sessionRefused(res: Response): Promise<Error> {
  // 429/503 put the sentence in `message`; `error` is only a code.
  const answer = await res.json().catch(() => null) as { message?: unknown } | null;
  const reason = typeof answer?.message === 'string' && answer.message.trim() !== ''
    ? answer.message.trim().slice(0, MAX_REASON_LENGTH)
    : `It answered HTTP ${res.status}. Try again later.`;
  const detail = new ActionableError({
    goal: 'Share to the Community Library',
    problem: `The community server would not start an anonymous session (HTTP ${res.status}): ${reason}`,
    location: 'communitySession.submitWithSession',
    nextSteps: ['Try again later', 'Check the community server URL in Settings'],
    httpStatus: res.status,
  });
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'community-session',
    level: 'warn',
    message: detail.problem,
    error: { name: detail.name, message: detail.message, stack: detail.stack },
  });
  return new Error(`Couldn't share. ${reason}`);
}
