// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/589 (Security, from the t/579 incident): the exposure of server flight-recorder dumps to anonymous visitors ran from August with
// no signal, because request logs carried no caller class, so a log read could only say "no anonymous list or download", not prove
// it. Every request that matches a route under /api/admin/, /api/flight-recorder/, /api/analytics/ or /api/calibration/ now logs
// one line when it ends: the route PATTERN, the method, the caller CLASS (anonymous, signed-in or admin) and the response status.
// No name, email, storage id, stable id, IP or path parameter. The alert rule on it (a 2xx to a non-admin on a route that should be
// admin-only) is DeployAzure's; this only makes the facts visible.

import type http from 'http';
import { log } from './logger.js';
import { getCurrentUser } from './security/userContext.js';
import { isAdmin } from './community/community.js';

const SENSITIVE_PREFIXES = ['/api/admin', '/api/flight-recorder', '/api/analytics', '/api/calibration'];

/** True for a route pattern at or under one of the four prefixes (so `/api/admin-x` is not matched). */
export function isSensitiveRoute(routePath: string): boolean {
  return SENSITIVE_PREFIXES.some(p => routePath === p || routePath.startsWith(p + '/'));
}

export type CallerClass = 'anonymous' | 'signed-in' | 'admin';

/** The class of the request being served. A request outside any context counts as anonymous: the safe reading for an alert. */
export function currentCallerClass(): CallerClass {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) return 'anonymous';
  return isAdmin() ? 'admin' : 'signed-in';
}

/** Arm the end-of-request line for a sensitive route; a no-op for every other route. The class is read now, while the request context is live. */
export function logSensitiveRoute(res: http.ServerResponse, method: string | undefined, routePath: string): void {
  if (!isSensitiveRoute(routePath)) return;
  const callerClass = currentCallerClass();
  res.once('close', () => {
    log.server.info({
      event: 'sensitive_route', route: routePath, method, caller_class: callerClass,
      status: res.statusCode, completed: res.writableFinished,
    }, 'Sensitive route request');
  });
}
