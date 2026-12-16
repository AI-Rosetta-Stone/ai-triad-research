import { describe, it, expect, vi } from 'vitest';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { createErrorReportGuard, guardedReport, errorReportGuard, DEDUPE_WINDOW_MS, MAX_PER_MINUTE, BACKOFF_MS } from './errorReportGuard';

const e = (message: string, name = 'TypeError', stack = 'at a\nat b\nat c') => ({ name, message, stack });

describe('errorReportGuard (t/2368)', () => {
  it('sends an error once, then drops identical repeats inside the window, then sends it again after', () => {
    const g = createErrorReportGuard();
    expect(g.admit(e('boom'), 0)).toBe(true);
    for (let i = 1; i <= 300; i++) expect(g.admit(e('boom'), i * 10)).toBe(false);
    expect(g.admit(e('boom'), DEDUPE_WINDOW_MS + 1)).toBe(true);
  });

  it('different errors are different (name, message, stack top)', () => {
    const g = createErrorReportGuard();
    expect(g.admit(e('a'), 0)).toBe(true);
    expect(g.admit(e('b'), 1)).toBe(true);
    expect(g.admit(e('a', 'RangeError'), 2)).toBe(true);
    expect(g.admit(e('a', 'TypeError', 'at x\nat y\nat z'), 3)).toBe(true);
  });

  it('caps the total at MAX_PER_MINUTE in a rolling minute, then recovers', () => {
    const g = createErrorReportGuard();
    for (let i = 0; i < MAX_PER_MINUTE; i++) expect(g.admit(e(`m${i}`), i)).toBe(true);
    expect(g.admit(e('one more'), 100)).toBe(false);
    expect(g.admit(e('after the minute'), 61_000)).toBe(true);
  });

  it('backs off for the server\'s Retry-After after a 429, else a minute; other statuses do not back off', () => {
    const g = createErrorReportGuard();
    g.refused(500, undefined, 0);
    expect(g.admit(e('x'), 1)).toBe(true);
    g.refused(429, 120, 10);
    expect(g.admit(e('y'), 119_000)).toBe(false);
    expect(g.admit(e('y2'), 130_001)).toBe(true);
    g.refused(429, undefined, 200_000);
    expect(g.admit(e('z'), 200_000 + BACKOFF_MS - 1)).toBe(false);
    expect(g.admit(e('z2'), 200_000 + BACKOFF_MS + 1)).toBe(true);
  });

  it('never reports the reporter\'s own failure', () => {
    const g = createErrorReportGuard();
    expect(g.admit(e('POST /api/admin/errors failed with HTTP 429: too many'), 0)).toBe(false);
    expect(g.admit(e('Error report submission failed'), 1)).toBe(false);
    expect(g.admit({ name: 'Error', message: 'x', stack: 'at fetch (/api/admin/errors)' }, 2)).toBe(false);
  });

  it('records one WARN per distinct dropped error, not one per drop', () => {
    record.mockReset();
    const g = createErrorReportGuard();
    g.admit(e('dup'), 0);
    for (let i = 1; i < 50; i++) g.admit(e('dup'), i);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'error-report-guard' });
  });
});

describe('guardedReport (t/2368)', () => {
  it('265 identical errors in 3 seconds make one request', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true });
    for (let i = 0; i < 265; i++) await guardedReport(e('loop', 'Error', `at loop-${'same'}`), send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('a 429 from the send starts a back-off and rethrows', async () => {
    const send = vi.fn().mockRejectedValue(Object.assign(new Error('429'), { httpStatus: 429, retryAfterS: 30 }));
    await expect(guardedReport(e('first-unique-1'), send)).rejects.toThrow('429');
    const send2 = vi.fn().mockResolvedValue({ ok: true });
    expect(await guardedReport(e('second-unique-2'), send2)).toEqual({ ok: false });
    expect(send2).not.toHaveBeenCalled();
    expect(errorReportGuard).toBeDefined();
  });
});
