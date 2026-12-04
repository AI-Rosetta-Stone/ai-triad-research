// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1104: a one-call preflight for the CI golden evals, so a provider quota error is reported as its own
 * outcome instead of as a regression. The Gemini quota error ("You exceeded your current quota") is retried by
 * the adapter with 2-minute waits, so without this the golden step sat in retries until the job timeout
 * cancelled it and the log never said why. The preflight asks for one tiny answer under a short timeout and
 * classifies what it saw.
 */

export type PreflightKind = 'ok' | 'quota_429' | 'no_answer' | 'error';

export interface PreflightResult {
  kind: PreflightKind;
  /** One line a person can act on. */
  detail: string;
}

const QUOTA_RE = /\b429\b[\s\S]{0,400}(?:exceeded your current quota|quota)|exceeded your current quota/i;

/**
 * Run `call` (one provider request) with `timeoutMs`. The adapter reports each failed attempt on stderr
 * (`[retry] <backend>/<model> attempt n/5 failed (Gemini 429: ...)`) long before its own retry wait ends, so the
 * stream is read for the duration of the call to tell a quota refusal from a slow or down provider.
 */
export async function preflightProvider(
  call: () => Promise<unknown>,
  timeoutMs: number,
  errStream: { write: (chunk: never, ...rest: never[]) => boolean } = process.stderr,
): Promise<PreflightResult> {
  let seen = '';
  const original = errStream.write.bind(errStream);
  (errStream as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => {
    if (seen.length < 20_000) seen += String(chunk);
    return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      call().then(() => 'ok' as const, (err: unknown) => ({ err })),
      new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs); }),
    ]);
    if (outcome === 'ok') return { kind: 'ok', detail: 'provider answered the preflight' };
    const errText = outcome === 'timeout' ? '' : String((outcome as { err: unknown }).err);
    if (QUOTA_RE.test(seen) || QUOTA_RE.test(errText)) {
      return { kind: 'quota_429', detail: 'the provider refused the call with 429 (quota exceeded): the key has no quota left; this is not a regression in the engine' };
    }
    if (outcome === 'timeout') {
      return { kind: 'no_answer', detail: `the provider gave no answer in ${Math.round(timeoutMs / 1000)}s (outage or rate limiting); this is not a regression in the engine` };
    }
    return { kind: 'error', detail: `the preflight call failed: ${errText.replace(/\s+/g, ' ').trim().slice(0, 200)}` };
  } finally {
    if (timer) clearTimeout(timer);
    (errStream as { write: unknown }).write = original;
  }
}
