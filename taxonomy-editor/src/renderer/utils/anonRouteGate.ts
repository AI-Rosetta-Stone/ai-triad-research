// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/678 (t/574 §5): the server denies these GETs to anonymous visitors (403 anon_route_blocked, report-only
// until enforcement). Security's would-deny log (t/678#10) shows the SPA calling them for anonymous
// visitors, and enforcement needs zero such hits, so callers skip the request instead of handling the denial.
// `checkAnonymousSession` is memoized and resolves false (signed in) when the auth check fails, so a
// signed-in user is never cut off by a flaky check; the call then fails quietly as it did before.

import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const skippedThisSession = new Set<string>();

/**
 * True when the caller should not request `route` because the visitor is anonymous. Records one info event
 * per route per page load when it skips, so a dump shows which features were held back.
 */
export async function skipForAnonymous(route: string, component: string): Promise<boolean> {
  let anonymous: boolean;
  try {
    anonymous = await api.checkAnonymousSession();
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component, level: 'warn',
      message: `Anonymous check failed before ${route}; requesting it as signed-in (WARN: fallback)`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
  if (anonymous && !skippedThisSession.has(route)) {
    skippedThisSession.add(route);
    getGlobalRecorder()?.record({ type: 'state.change', component, level: 'info', message: `Skipped ${route} for an anonymous visitor (t/678)` });
  }
  return anonymous;
}

/** Test seam: forget which routes were already reported. */
export function resetAnonRouteGateForTests(): void {
  skippedThisSession.clear();
}
