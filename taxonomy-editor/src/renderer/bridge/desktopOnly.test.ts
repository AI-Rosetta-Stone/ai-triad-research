// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { desktopOnlyError, isDesktopOnly } from './desktopOnly';

describe('desktopOnlyError (t/2602)', () => {
  it('carries the desktop_only code and names the call; a plain Error does not match', () => {
    const err = desktopOnlyError('readResearchFile');
    expect(isDesktopOnly(err)).toBe(true);
    expect(err.problem).toContain('readResearchFile');
    expect(isDesktopOnly(new Error('x'))).toBe(false);
    expect(isDesktopOnly(null)).toBe(false);
  });
});

describe('isDesktopOnly rejects other ActionableErrors (t/2602)', () => {
  it('an ActionableError with another code, or none, is not a desktop-only error', async () => {
    const { ActionableError } = await import('@lib/debate/errors');
    const base = { goal: 'g', problem: 'p', location: 'l', nextSteps: ['n'] };
    expect(isDesktopOnly(new ActionableError({ ...base, code: 'topic_route_unavailable' }))).toBe(false);
    expect(isDesktopOnly(new ActionableError(base))).toBe(false);
  });
});
