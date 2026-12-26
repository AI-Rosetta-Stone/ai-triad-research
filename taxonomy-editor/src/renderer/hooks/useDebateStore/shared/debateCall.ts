// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3530: which model call the debate is waiting on. Models differ by stage and speaker, so only the call site knows. The
// newest call wins when several overlap; a wait between retries is not a call in flight. No store import: it would close a cycle.

export interface DebateCall { model: string | undefined; startedAt: number }

const inFlight: DebateCall[] = [];
let tell: (newest: DebateCall | null) => void = () => {};

export function onDebateCallChange(listener: (newest: DebateCall | null) => void): void { tell = listener; }

export async function trackDebateCall<T>(model: string | undefined, run: () => Promise<T>): Promise<T> {
  const call: DebateCall = { model, startedAt: Date.now() };
  inFlight.push(call);
  tell(call);
  try {
    return await run();
  } finally {
    inFlight.splice(inFlight.indexOf(call), 1);
    tell(inFlight.at(-1) ?? null);
  }
}
