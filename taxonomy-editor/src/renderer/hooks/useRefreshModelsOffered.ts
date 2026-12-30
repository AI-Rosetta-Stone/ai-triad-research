// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { anonRefusalLine } from '../bridge/anonLimit';
import { useAuthStatus } from './useAuthStatus';

/** t/3733 (Design): a signed-out website visitor isn't offered Refresh Models. On the web it stays hidden until the
 *  sign-in state is known, so it never appears and then vanishes. Desktop always offers it. */
export function useRefreshModelsOffered(): boolean {
  const auth = useAuthStatus();
  return import.meta.env.VITE_TARGET !== 'web' || auth?.anonymous === false;
}

/** The line for a refresh refused because the website session has ended, or null. The server's own text is never shown. */
export function refreshSessionEndedLine(err: unknown): string | null {
  const ended = import.meta.env.VITE_TARGET === 'web' && (err as { httpStatus?: number } | null)?.httpStatus === 401;
  return ended ? anonRefusalLine({ kind: 'no_session' }, false) : null;
}
