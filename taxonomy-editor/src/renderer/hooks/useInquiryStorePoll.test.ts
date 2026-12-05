// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of useInquiryStore's poll loop before poll() is split. Pins the recorder
// events (message, fields, attempt numbering), the ceiling failure, the stale-job guards and which statuses end polling.
// useInquiryStore.test.ts keeps the broader flow tests.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  api: { startInquiry: vi.fn(), getInquiry: vi.fn(), listInquiries: vi.fn(), loadCommunityInquiry: vi.fn(), renameInquiry: vi.fn(), deleteInquiry: vi.fn() },
  records: [] as Array<Record<string, unknown>>,
}));

vi.mock('@bridge', () => ({ api: h.api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));

import { useInquiryStore } from './useInquiryStore';

const view = (o: Record<string, unknown> = {}) => ({ jobId: 'j', status: 'debating', progressPct: 40, terminationReason: null, resultId: null, error: null, ...o });
const store = () => useInquiryStore.getState();
const polls = () => h.api.getInquiry.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.records.length = 0;
  store().reset();
  useInquiryStore.setState({ question: 'Q?', fidelity: 'standard' });
});
afterEach(() => { store()._stopPolling(); vi.useRealTimers(); });

describe('useInquiryStore poll loop (t/1035)', () => {
  it('a transient failure records attempt, backoff and is_terminal false, and counts up across failures', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j1' });
    h.api.getInquiry.mockRejectedValue(new TypeError('blip'));
    await store().startInquiry();
    expect(h.records).toHaveLength(1);
    expect(h.records[0]).toMatchObject({
      type: 'system.error', component: 'inquiry-store', level: 'warn', message: 'Poll failed for inquiry j1 (attempt 1)',
      error: { name: 'TypeError', message: 'TypeError: blip' }, data: { attempt: 1, backoff_interval_ms: 6000, is_terminal: false },
    });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(h.records[1]).toMatchObject({ message: 'Poll failed for inquiry j1 (attempt 2)', data: { attempt: 2, backoff_interval_ms: 12000, is_terminal: false } });
    expect(store().pollError).toBe('blip');
  });

  it('a non-Error rejection becomes the pollError text via String()', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j2' });
    h.api.getInquiry.mockRejectedValue('plain string');
    await store().startInquiry();
    expect(store().pollError).toBe('plain string');
    expect(h.records[0]).toMatchObject({ error: { name: 'Error', message: 'plain string' } });
  });

  it('a failed poll after the job was superseded sets no pollError and schedules nothing', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j3' });
    let rejectPoll: (e: unknown) => void = () => {};
    h.api.getInquiry.mockReturnValueOnce(new Promise((_r, rej) => { rejectPoll = rej; }));
    await store().startInquiry();
    store().reset();
    rejectPoll(new Error('late'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store().pollError).toBeNull();
    expect(polls()).toBe(1);
  });

  it('a 404 records a terminal event with the attempt after earlier failures and no backoff', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j4' });
    h.api.getInquiry
      .mockRejectedValueOnce(new Error('blip'))
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 404'), { httpStatus: 404 }));
    await store().startInquiry();
    await vi.advanceTimersByTimeAsync(6_000);
    const rec = h.records[h.records.length - 1];
    expect(rec).toMatchObject({
      type: 'system.error', component: 'inquiry-store', level: 'warn', message: 'Inquiry j4 not found (HTTP 404) — stopping poll',
      data: { attempt: 2, backoff_interval_ms: null, is_terminal: true },
    });
    expect(store().status).toBe('failed');
    expect(store().error).toBe('This inquiry is no longer available. The server restarted while it was running, so the run was lost. Starting a new inquiry will re-run it.');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(polls()).toBe(2);
  });

  it('a 404 for a superseded job still records but leaves the new state alone', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j5' });
    let rejectPoll: (e: unknown) => void = () => {};
    h.api.getInquiry.mockReturnValueOnce(new Promise((_r, rej) => { rejectPoll = rej; }));
    await store().startInquiry();
    store().reset();
    rejectPoll(Object.assign(new Error('HTTP 404'), { httpStatus: 404 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.records.some(r => r.message === 'Inquiry j5 not found (HTTP 404) — stopping poll')).toBe(true);
    expect(store().status).toBeNull();
    expect(store().error).toBeNull();
  });

  it('the ceiling failure has its exact text, stops the timer, and sets no jobId change', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j6' });
    h.api.getInquiry.mockResolvedValue(view({ status: 'debating' }));
    await store().startInquiry();
    await vi.advanceTimersByTimeAsync(60 * 60_000 + 10_000);
    expect(store().status).toBe('failed');
    expect(store().error).toBe('Timed out waiting for a status update — the inquiry may still be running server-side, but this client gave up polling.');
    const n = polls();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(polls()).toBe(n);
  });

  it('a scheduled poll for a job that is no longer current makes no request', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j7' });
    h.api.getInquiry.mockResolvedValue(view({ status: 'debating' }));
    await store().startInquiry();
    expect(polls()).toBe(1);
    useInquiryStore.setState({ jobId: 'other' }); // the timer is still armed for j7
    await vi.advanceTimersByTimeAsync(3_000);
    expect(polls()).toBe(1);
  });

  it('a response that lands after the job changed is discarded', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j8' });
    let resolvePoll: (v: unknown) => void = () => {};
    h.api.getInquiry.mockReturnValueOnce(new Promise((res) => { resolvePoll = res; }));
    await store().startInquiry();
    useInquiryStore.setState({ jobId: 'other', status: 'queued', progressPct: 1 });
    resolvePoll(view({ status: 'judging', progressPct: 90 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store().status).toBe('queued');
    expect(store().progressPct).toBe(1);
  });

  it.each(['done', 'done_truncated', 'failed'])('%s ends polling', async (status) => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j9' });
    h.api.getInquiry.mockResolvedValue(view({ status, error: status === 'failed' ? 'boom' : null, progressPct: 100 }));
    await store().startInquiry();
    expect(store().status).toBe(status);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(polls()).toBe(1);
    expect(store().error).toBe(status === 'failed' ? 'boom' : null);
  });

  it.each(['queued', 'grounding', 'debating', 'judging', 'synthesizing'])('%s keeps polling', async (status) => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j10' });
    h.api.getInquiry.mockResolvedValue(view({ status }));
    await store().startInquiry();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(polls()).toBe(2);
  });

  it('a successful poll clears the failure counter, so the next failure is attempt 1 again', async () => {
    h.api.startInquiry.mockResolvedValue({ jobId: 'j11' });
    h.api.getInquiry
      .mockRejectedValueOnce(new Error('a'))
      .mockResolvedValueOnce(view({ status: 'debating' }))
      .mockRejectedValueOnce(new Error('b'));
    await store().startInquiry();
    await vi.advanceTimersByTimeAsync(6_000);
    await vi.advanceTimersByTimeAsync(3_000);
    const last = h.records[h.records.length - 1];
    expect(last).toMatchObject({ message: 'Poll failed for inquiry j11 (attempt 1)', data: { attempt: 1, backoff_interval_ms: 6000 } });
  });
});
