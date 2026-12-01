// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/916: the live debate abort signal, mirrored here by guards.ts so modules the store's slices import
// (rateLimitRetry.ts) can read it without importing guards.ts, which imports the store and would close an
// import cycle (sessionSlice -> rateLimitRetry -> guards -> store -> sessionSlice). Zero dependencies.

let current: AbortSignal | undefined;

/** Called by guards.ts whenever it creates or clears the debate's AbortController. */
export function setDebateAbortSignal(signal: AbortSignal | undefined): void {
  current = signal;
}

/** The signal of the debate's current AbortController, or undefined when none is active. */
export function getDebateAbortSignal(): AbortSignal | undefined {
  return current;
}
