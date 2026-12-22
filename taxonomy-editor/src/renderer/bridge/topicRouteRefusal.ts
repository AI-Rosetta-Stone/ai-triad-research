// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2587 (Phase 6 gate, t/2170 B0): under a non-default topic the server refuses a route it has not converted with 403 and body `{ code: 'topic_route_unavailable' }`.
// That is a stated limit of the topic, not a failure and not a permissions problem, so the bridge gives it its own error code and every caller can tell it apart from
// a real 403 (which keeps the "check your authentication" steps). The ONE place the body's `code` is read is here.

import { ActionableError } from '@lib/debate/errors';

export const TOPIC_ROUTE_UNAVAILABLE = 'topic_route_unavailable';

/** True when `err` is the bridge's error for a route this topic does not offer. */
export function isTopicRouteUnavailable(err: unknown): boolean {
  return err instanceof ActionableError && err.code === TOPIC_ROUTE_UNAVAILABLE;
}

/** Re-labels an HTTP error built from a 403 whose body carries the refusal code; any other error comes back unchanged. The body text is the tail of `err.problem` ("... HTTP 403: <body>"). */
export function withTopicRefusal(status: number, err: ActionableError): ActionableError {
  if (status !== 403) return err;
  if (typeof err.problem !== 'string') return err; // an error built without a problem text (a test double, a wrapped error) has no body to read
  const at = err.problem.indexOf('HTTP 403: ');
  if (at < 0) return err;
  try {
    const body = JSON.parse(err.problem.slice(at + 'HTTP 403: '.length)) as Record<string, unknown>;
    if (body.code !== TOPIC_ROUTE_UNAVAILABLE) return err;
  } catch { /* telemetry — silent by design: a 403 whose body is not JSON is an ordinary 403, left as built */ return err; }
  return new ActionableError({
    goal: err.goal,
    problem: 'This topic does not offer that part of the site.',
    location: err.location,
    nextSteps: ['Go back to a page this topic offers'],
    httpStatus: 403,
    code: TOPIC_ROUTE_UNAVAILABLE,
  });
}
