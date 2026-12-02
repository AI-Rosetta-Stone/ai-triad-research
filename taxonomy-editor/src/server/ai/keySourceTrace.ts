// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/914 (Diagnostics p/324#9): which key served a generate call. A byok caller with no client key and no stored key
// runs on the shared pool and gets the pool-fallback RPM; the logs could not say which case a 429 was. The route
// notes the source once it knows it; the 429 line and the `generate outcome` line for the SAME request read it.
//
// Carried in a WeakMap keyed by the per-request user context object (userContext.ts's AsyncLocalStorage store), so
// nothing in security/ changes and nothing leaks across requests. No context (desktop, tests) means no source.
// Values are classes, never a key or any part of one.

import { getCurrentUser } from '../security/userContext.js';

export type KeySource = 'client' | 'stored' | 'pool' | 'platform';

const sources = new WeakMap<object, KeySource>();

/** Record how this request's key was chosen. A no-op outside a request context. */
export function noteKeySource(source: KeySource): void {
  try {
    const ctx = getCurrentUser();
    if (ctx) sources.set(ctx, source);
  } catch { /* telemetry: silent by design. A log field must never fail a generation request. */ }
}

/** The key source noted for the current request, or undefined when none was noted or there is no context. */
export function currentKeySource(): KeySource | undefined {
  try {
    const ctx = getCurrentUser();
    return ctx ? sources.get(ctx) : undefined;
  } catch { return undefined; /* telemetry: silent by design (a log field never fails a generation) */ }
}
