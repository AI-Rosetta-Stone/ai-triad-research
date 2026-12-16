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
    await runLeadImagePick(s.get, s.set, 'd1');
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith('d1');
    expect(s.state.activeDebate).toMatchObject({ lead_image: LI, lead_image_attempt: ATTEMPT });
    expect(s.state.saveDebate).toHaveBeenCalledWith('leadImage');
    // The next save reads the in-memory debate: both fields are still on it.
    expect(s.state.activeDebate.transcript).toHaveLength(1);
  });

  it('a no-match answer stores the attempt only', async () => {
    pick.mockResolvedValue({ lead_image_attempt: { at: ATTEMPT.at, outcome: 'no-match' } });
    const s = store();
    await runLeadImagePick(s.get, s.set, 'd1');
    expect(s.state.activeDebate.lead_image).toBeUndefined();
    expect(s.state.activeDebate.lead_image_attempt).toMatchObject({ outcome: 'no-match' });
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
