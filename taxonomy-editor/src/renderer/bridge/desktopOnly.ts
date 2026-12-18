// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2602: a bridge call whose handler exists only in the desktop app (the server serves no such route). The web bridge throws this WITHOUT making a request, so the
// caller can show "available in the desktop app only" instead of an empty set after a 404 that was swallowed into null. The code is the one place callers test.

import { ActionableError } from '@lib/debate/errors';

export const DESKTOP_ONLY = 'desktop_only';

export function desktopOnlyError(call: string): ActionableError {
  return new ActionableError({
    goal: 'Use a desktop-only feature',
    problem: `${call} is available in the desktop app only; the web server has no route for it.`,
    location: `web-bridge.${call}`,
    nextSteps: ['Use the desktop app for this feature'],
    code: DESKTOP_ONLY,
  });
}

export function isDesktopOnly(err: unknown): boolean {
  return err instanceof ActionableError && err.code === DESKTOP_ONLY;
}
