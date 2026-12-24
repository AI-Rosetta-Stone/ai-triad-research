// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The ActionableError shape a failed op-ed run is shown as. */
export interface ActionableShape { goal?: string; problem: string; location?: string; nextSteps: string[]; }

const FALLBACK = 'The op-ed could not be created.';
/** Electron wraps a failure in main as "Error invoking remote method 'x': ActionableError: <dump>". */
const IPC_PREFIX = /^(?:Error:\s*)?Error invoking remote method '[^']+':\s*/;

/** t/3228: the problem and the steps out of an ActionableError's text; goal and location are for the log, not the reader. */
function fromText(message: string): ActionableShape {
  const text = message.replace(IPC_PREFIX, '').replace(/^(?:[A-Za-z]*Error:\s*)+/, '');
  const problem = /^[ \t]*(?:Error|Problem):[ \t]*([\s\S]*?)(?=\n[ \t]*(?:Inner error|Location|Resolve|Next steps):|$(?![\s\S]))/im.exec(text)?.[1];
  if (!/^[ \t]*Goal:/m.test(text) || !problem) return { problem: text.trim() || FALLBACK, nextSteps: [] };
  const resolve = /^[ \t]*(?:Resolve|Next steps):([\s\S]*)$/im.exec(text)?.[1] ?? '';
  return {
    problem: problem.split('\n').map(l => l.trim()).filter(Boolean).join('\n'),
    nextSteps: resolve.split('\n').map(l => l.replace(/^[ \t]*(?:\d+\.|-)[ \t]*/, '').trim()).filter(Boolean),
  };
}

/** Normalize a thrown error to the ActionableError shape (Goal/Problem/Location/Next Steps). */
export function toActionable(err: unknown): ActionableShape {
  const e = err as { goal?: string; problem?: string; location?: string; nextSteps?: unknown; message?: string };
  if (e && Array.isArray(e.nextSteps)) {
    return { goal: e.goal, problem: e.problem ?? e.message ?? FALLBACK, location: e.location, nextSteps: e.nextSteps as string[] };
  }
  return fromText(err instanceof Error ? err.message : String(err));
}
