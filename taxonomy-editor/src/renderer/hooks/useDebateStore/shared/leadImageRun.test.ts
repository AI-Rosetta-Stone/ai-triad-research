// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const pick = vi.fn();
vi.mock('@bridge', () => ({ api: { pickDebateLeadImage: (...a: unknown[]) => pick(...a) } }));
const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { runLeadImagePick, __resetLeadImageAskedForTests } from './leadImageRun';

const LI = { source: 'openverse', alt: 'x', width: 800, height: 400 };
const ATTEMPT = { at: '2026-12-16T00:00:00.000Z', outcome: 'stored', query: 'q' };
const withSynthesis = { id: 'd1', transcript: [{ id: 'e1', type: 'synthesis', metadata: { synthesis: { ok: true } } }] };

function store(debate: Record<string, unknown> | null = withSynthesis, over: Record<string, unknown> = {}) {
  const state: any = { communityReadOnly: false, activeDebate: debate, saveDebate: vi.fn(async () => undefined), ...over };
  return { state, get: () => state, set: (p: any) => Object.assign(state, p) };
}

beforeEach(() => { pick.mockReset(); record.mockReset(); __resetLeadImageAskedForTests(); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runLeadImagePick (t/2284)', () => {
  it('asks once per debate with only the id, then merges both fields and saves (the merge survives the next save)', async () => {
    pick.mockResolvedValue({ lead_image: LI, lead_image_attempt: ATTEMPT });
    const s = store();
    const saved: Array<Record<string, unknown>> = [];
    s.state.saveDebate.mockImplementation(async () => { saved.push(structuredClone(s.state.activeDebate)); });
    await runLeadImagePick(s.get, s.set, 'd1');
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith('d1');
    expect(s.state.activeDebate).toMatchObject({ lead_image: LI, lead_image_attempt: ATTEMPT });
    expect(s.state.saveDebate).toHaveBeenCalledWith('leadImage');
    // The save that follows the merge serializes BOTH server-owned fields from the current in-memory debate.
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ lead_image: LI, lead_image_attempt: ATTEMPT });
    expect(saved[0].transcript).toHaveLength(1);
  });

  it('t/2610: a debate whose synthesis is on the `concluding` entry is asked for (as real debates carry it)', async () => {
    pick.mockResolvedValue({ lead_image: LI, lead_image_attempt: ATTEMPT });
    const s = store({ id: 'd1', transcript: [{ id: 'e1', type: 'concluding', metadata: { synthesis: { ok: true } } }] });
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(pick).toHaveBeenCalledWith('d1');
  });

  it('t/2610: an entry with no synthesis object (missing, null, or a string) does not count, whatever its type', async () => {
    for (const metadata of [undefined, { synthesis: null }, { synthesis: 'text' }, {}]) {
      __resetLeadImageAskedForTests();
      const s = store({ id: 'd1', transcript: [{ id: 'e1', type: 'concluding', metadata }] });
      await runLeadImagePick(s.get, s.set, 'd1');
    }
    expect(pick).not.toHaveBeenCalled();
  });

  it('a no-match answer stores the attempt only', async () => {
    pick.mockResolvedValue({ lead_image_attempt: { at: ATTEMPT.at, outcome: 'no-match' } });
    const s = store();
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(s.state.activeDebate.lead_image).toBeUndefined();
    expect(s.state.activeDebate.lead_image_attempt).toMatchObject({ outcome: 'no-match' });
  });

  it('t/2687: an image-only answer stores the image without inventing an attempt', async () => {
    pick.mockResolvedValue({ lead_image: LI });
    const s = store();
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(s.state.activeDebate.lead_image).toEqual(LI);
    expect(Object.hasOwn(s.state.activeDebate, 'lead_image_attempt')).toBe(false);
    expect(s.state.saveDebate).toHaveBeenCalledWith('leadImage');
  });

  it('does not call when a lead_image or an attempt exists, there is no synthesis, or it is a community copy', async () => {
    for (const s of [
      store({ ...withSynthesis, lead_image: LI }), store({ ...withSynthesis, lead_image_attempt: ATTEMPT }),
      store({ id: 'd1', transcript: [{ id: 'e1', type: 'statement' }] }), store(withSynthesis, { communityReadOnly: true }), store(null),
    ]) { __resetLeadImageAskedForTests(); await runLeadImagePick(s.get, s.set, 'd1'); }
    expect(pick).not.toHaveBeenCalled();
  });

  it('a null answer (web, or nothing to do) changes nothing and does not save', async () => {
    pick.mockResolvedValue(null);
    const s = store();
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(s.state.activeDebate).toEqual(withSynthesis);
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });

  it('t/2296 item 9: a null answer is not asked again (asked is recorded before the call, not after a good answer)', async () => {
    pick.mockResolvedValue(null);
    const s = store();
    await runLeadImagePick(s.get, s.set, 'd1');
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it('t/2296 item 9: a second run while the first call is still out does not ask again', async () => {
    let resolve!: (v: unknown) => void;
    pick.mockReturnValue(new Promise(r => { resolve = r; }));
    const s = store();
    const first = runLeadImagePick(s.get, s.set, 'd1');
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(pick).toHaveBeenCalledTimes(1);
    resolve(null);
    await first;
  });

  it('drops the result when another debate is open by the time it resolves', async () => {
    let resolve!: (v: unknown) => void;
    pick.mockReturnValue(new Promise(r => { resolve = r; }));
    const s = store();
    const run = runLeadImagePick(s.get, s.set, 'd1');
    s.state.activeDebate = { id: 'd2', transcript: [] };
    resolve({ lead_image: LI, lead_image_attempt: ATTEMPT });
    await run;
    expect(s.state.activeDebate).toEqual({ id: 'd2', transcript: [] });
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });

  it('merges into the CURRENT debate (entries added while the call was out are kept)', async () => {
    let resolve!: (v: unknown) => void;
    pick.mockReturnValue(new Promise(r => { resolve = r; }));
    const s = store();
    const run = runLeadImagePick(s.get, s.set, 'd1');
    s.state.activeDebate = { ...s.state.activeDebate, transcript: [...withSynthesis.transcript, { id: 'e2', type: 'statement' }] };
    resolve({ lead_image: LI, lead_image_attempt: ATTEMPT });
    await run;
    expect(s.state.activeDebate.transcript).toHaveLength(2);
    expect(s.state.activeDebate.lead_image).toEqual(LI);
  });

  it('a rejected promise records a warning and changes nothing', async () => {
    pick.mockRejectedValue(new Error('boom'));
    const s = store();
    await expect(runLeadImagePick(s.get, s.set, 'd1')).resolves.toBeUndefined();
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', level: 'warn', debate_id: 'd1', component: 'debate-store' });
    expect(s.state.activeDebate).toEqual(withSynthesis);
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });
});

describe('runLeadImagePick: re-ask a stale fetch-failed attempt (t/2365)', () => {
  const NOW = Date.parse('2026-12-17T12:00:00.000Z');
  const failed = (at: string) => ({ ...withSynthesis, lead_image_attempt: { at, outcome: 'fetch-failed', query: 'q' } });

  it('asks again once for a fetch-failed attempt 24 hours old or older, and merges the answer', async () => {
    pick.mockResolvedValue({ lead_image: LI, lead_image_attempt: ATTEMPT });
    const s = store(failed('2026-12-16T12:00:00.000Z'));
    await runLeadImagePick(s.get, s.set, 'd1', { retryOnly: true, now: NOW });
    await runLeadImagePick(s.get, s.set, 'd1', { retryOnly: true, now: NOW });
    expect(pick).toHaveBeenCalledTimes(1);
    expect(s.state.activeDebate).toMatchObject({ lead_image: LI, lead_image_attempt: ATTEMPT });
  });

  it('does not ask for a fetch-failed attempt under 24 hours old', async () => {
    const s = store(failed('2026-12-16T12:00:01.000Z'));
    await runLeadImagePick(s.get, s.set, 'd1', { retryOnly: true, now: NOW });
    expect(pick).not.toHaveBeenCalled();
  });

  it('never re-asks no-match, stored, disabled, a missing or unreadable time, or a debate that has an image', async () => {
    const old = '2026-12-01T00:00:00.000Z';
    for (const attempt of [{ at: old, outcome: 'no-match' }, { at: old, outcome: 'stored' }, { at: old, outcome: 'disabled' }, { outcome: 'fetch-failed' }, { at: 'not a date', outcome: 'fetch-failed' }]) {
      __resetLeadImageAskedForTests();
      const s = store({ ...withSynthesis, lead_image_attempt: attempt });
      await runLeadImagePick(s.get, s.set, 'd1', { retryOnly: true, now: NOW });
    }
    __resetLeadImageAskedForTests();
    const s = store({ ...failed(old), lead_image: LI });
    await runLeadImagePick(s.get, s.set, 'd1', { retryOnly: true, now: NOW });
    expect(pick).not.toHaveBeenCalled();
  });

  it('the on-open ask (retryOnly) does not pick for a debate that never had an attempt', async () => {
    const s = store(withSynthesis);
    await runLeadImagePick(s.get, s.set, 'd1', { retryOnly: true, now: NOW });
    expect(pick).not.toHaveBeenCalled();
  });

  it('a stale retry still skips a community copy and a debate without a synthesis', async () => {
    const old = '2026-12-01T00:00:00.000Z';
    const a = store(failed(old), { communityReadOnly: true });
    const b = store({ id: 'd1', transcript: [], lead_image_attempt: { at: old, outcome: 'fetch-failed' } });
    await runLeadImagePick(a.get, a.set, 'd1', { retryOnly: true, now: NOW });
    __resetLeadImageAskedForTests();
    await runLeadImagePick(b.get, b.set, 'd1', { retryOnly: true, now: NOW });
    expect(pick).not.toHaveBeenCalled();
  });
});
