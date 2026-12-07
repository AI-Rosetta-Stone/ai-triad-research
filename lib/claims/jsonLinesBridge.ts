// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The JSON-lines bridge protocol shared by lib/entities/cli.ts and lib/translation/cli.ts (t/1459, t/1453#8).
 * PowerShell starts one long-lived process per pass run, writes one JSON object per line on stdin and reads one per line
 * on stdout, in order.
 *
 *   request  { "id": "<string>", ...payload }
 *   reply    { "id": "<the same id, always>", ...result }                       (success)
 *   reply    { "id": "<the same id, or null when the line had none>", "error": { "code", "message" } }   (per-line error)
 *
 * The reply to every request line is exactly one line, and always echoes the request's id (the caller fails a line whose
 * id does not match). A bad line (not JSON, not an object, no string id) or a handler that throws is a per-line error,
 * never a crash: the process keeps serving. Logs go to stderr only, never stdout.
 */

export interface BridgeError {
  code: string;
  message: string;
}

export type BridgeHandler = (request: Record<string, unknown> & { id: string }) => Promise<Record<string, unknown>>;

/** A handler's own refusal for one request (bad field), reported on that line with this code. */
export class BridgeRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** Handle one input line; returns the one output line (without the newline). Never throws. */
export async function handleLine(line: string, handler: BridgeHandler): Promise<string> {
  let id: string | null = null;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (e) {
      throw new BridgeRequestError('invalid_json', `the line is not valid JSON: ${(e as Error).message}`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BridgeRequestError('invalid_request', 'the line must be one JSON object');
    }
    const req = parsed as Record<string, unknown>;
    if (typeof req.id === 'string' && req.id !== '') id = req.id;
    if (id === null) throw new BridgeRequestError('invalid_request', 'the request needs a non-empty string "id"');
    const result = await handler(req as Record<string, unknown> & { id: string });
    return JSON.stringify({ ...result, id });
  } catch (e) {
    const code = e instanceof BridgeRequestError ? e.code : 'internal_error';
    const message = e instanceof Error ? e.message : String(e);
    const error: BridgeError = { code, message };
    return JSON.stringify({ id, error });
  }
}

/** Serve every line of `lines` in order, writing one reply line each. Blank lines are skipped (no reply). */
export async function serveLines(lines: AsyncIterable<string>, write: (line: string) => void, handler: BridgeHandler): Promise<number> {
  let served = 0;
  for await (const line of lines) {
    if (line.trim() === '') continue;
    write(await handleLine(line, handler));
    served += 1;
  }
  return served;
}

export const argOf = (argv: readonly string[], name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** A bridge process owns stdout for protocol lines only. Anything a dependency prints with console.log, info or debug
 *  (onnxruntime's "[onnxEmbedding] Using dml EP ...") is sent to stderr instead (PowerShell p/95#67). Call once at start-up
 *  of the process, never from a library or a test run. Returns a function that undoes it. */
export function routeLogsToStderr(): () => void {
  const saved = { log: console.log, info: console.info, debug: console.debug };
  const toStderr = (...a: unknown[]): void => console.error(...a);
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
  return () => Object.assign(console, saved);
}
