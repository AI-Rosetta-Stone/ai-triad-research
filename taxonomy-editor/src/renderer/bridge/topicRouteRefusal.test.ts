// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { ActionableError } from '@lib/debate/errors';
import { isTopicRouteUnavailable, withTopicRefusal, TOPIC_ROUTE_UNAVAILABLE } from './topicRouteRefusal';

const http = (status: number, body: string) => new ActionableError({
  goal: 'Fetch data from server', problem: `GET /api/x failed with HTTP ${status}: ${body}`, location: 'web-bridge.get', nextSteps: ['Verify your authentication'],
});

describe('topic route refusal (t/2587)', () => {
  it('a 403 whose body code is topic_route_unavailable becomes the distinct error, kept at status 403', () => {
    const out = withTopicRefusal(403, http(403, JSON.stringify({ code: TOPIC_ROUTE_UNAVAILABLE })));
    expect(isTopicRouteUnavailable(out)).toBe(true);
    expect(out.httpStatus).toBe(403);
    expect(out.nextSteps.join(' ')).not.toMatch(/authentication|API key/i);
  });

  it('an ordinary 403 (auth, API key tier, non-JSON body) is returned unchanged', () => {
    for (const body of ['{"error":"tier"}', '{"reason":"anon_route_blocked"}', '<html>no</html>', '']) {
      const err = http(403, body);
      expect(withTopicRefusal(403, err)).toBe(err);
      expect(isTopicRouteUnavailable(err)).toBe(false);
    }
  });

  it('an error with no problem text is returned unchanged, not thrown on (a test double or wrapped error)', () => {
    const err = { problem: undefined, httpStatus: 403 } as unknown as ActionableError;
    expect(withTopicRefusal(403, err)).toBe(err);
  });

  it('the code on any other status is not a refusal (only a 403 is)', () => {
    const err = http(403, JSON.stringify({ code: TOPIC_ROUTE_UNAVAILABLE }));
    expect(withTopicRefusal(404, err)).toBe(err); // the status the bridge passes decides, not just the text
  });

  it('isTopicRouteUnavailable is false for non-errors and plain errors', () => {
    expect(isTopicRouteUnavailable(null)).toBe(false);
    expect(isTopicRouteUnavailable(new Error('x'))).toBe(false);
  });
});
