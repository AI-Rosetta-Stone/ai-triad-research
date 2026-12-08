import { describe, expect, it } from 'vitest';
import { ActionableError } from '@lib/debate/errors';
import { mapErrorToUserMessage } from '../errorMessages.js';

describe('mapErrorToUserMessage characterization', () => {
  it.each([
    ['anon_oped_voices', 'Sign in to create more than one voice at a time.'],
    ['anon_debate_kind', 'Sign in to run Deep dive and Socratic debates.'],
    ['anon_debate_turns', 'This debate has reached the length limit for debates without signing in. Sign in to continue it.'],
    ['anon_debate_unsaved', "This debate couldn't be saved, so it can't continue. Try starting it again."],
    ['anon_debate_budget', 'This debate has used all the AI calls allowed without signing in. Sign in to continue it.'],
    ['anon_debate_daily', "You've started all the debates allowed per day without signing in. Sign in to start more, or try again tomorrow."],
  ])('uses the specific anonymous refusal line for %s', (code, expected) => {
    const err = Object.assign(new Error('server sentence'), {
      httpStatus: 403,
      problem: `POST /api/debates failed with HTTP 403: ${JSON.stringify({ reason: 'anon_limit', code })}`,
    });
    expect(mapErrorToUserMessage(err)).toBe(expected);
  });

  it('uses the retryable 503 line ahead of the generic overload classifier', () => {
    const err = Object.assign(new Error('server sentence'), {
      httpStatus: 503,
      problem: 'POST /api/debates failed with HTTP 503: {"retryable":true}',
    });
    expect(mapErrorToUserMessage(err)).toBe('Something went wrong on our side. Try again in a moment.');
  });

  it('preserves the fallback boundary and truncates only messages over 200 characters', () => {
    const text = 'x'.repeat(200);
    expect(mapErrorToUserMessage(text)).toBe(text);
    expect(mapErrorToUserMessage(text + 'y')).toBe(text + '...');
  });

  it('keeps already-actionable API key text and maps a raw bridge billing status to generic text', () => {
    expect(mapErrorToUserMessage(new Error('No API key configured for this model'))).toBe('No API key configured for this model');
    const err = new ActionableError({
      goal: 'Send request',
      problem: 'POST /api/ai/generate failed with HTTP 402: credits depleted',
      location: 'web-bridge.post',
      nextSteps: [],
    });
    Object.assign(err, { httpStatus: 402 });
    expect(mapErrorToUserMessage(err)).toBe('An unexpected error occurred. If this persists, try reloading.');
  });

  it('gives context length precedence over rate limits when both are present', () => {
    expect(mapErrorToUserMessage(new Error('429 context window'))).toBe(
      'Input is too long for this model. Try fewer debate rounds, compress the history, or switch to a model with a larger context window.',
    );
  });
});
