// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const run = vi.fn();
vi.mock('@bridge', () => ({ api: { runDebateRoundTitles: (...a: unknown[]) => run(...a) } }));
const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { runRoundTitles, __resetRoundTitlesAskedForTests } from './roundTitlesRun';

const TITLES = { model: 'm', generated_at: '2026-12-16T00:00:00.000Z', items: [{ entry_id: 'd1', round: 1, title: 'A title' }] };
const ATTEMPT = { at: '2026-12-16T00:00:00.000Z', outcome: 'stored' };
const done = { id: 'd1', transcript: [{ id: 'd1', type: 'statement' }, { id: 'c1', type: 'concluding' }] };

function store(debate: Record<string, unknown> | null = done, over: Record<string, unknown> = {}) {
  const state: any = { communityReadOnly: false, activeDebate: debate, saveDebate: vi.fn(async () => undefined), ...over };
  return { state, get: () => state, set: (p: any) => Object.assign(state, p) };
}

beforeEach(() => { run.mockReset(); record.mockReset(); __resetRoundTitlesAskedForTests(); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runRoundTitles (t/2294)', () => {
  it('asks once per debate with only the id, merges both fields and saves', async () => {
    run.mockResolvedValue({ round_titles: TITLES, round_titles_attempt: ATTEMPT });
    const s = store();
    await runRoundTitles(s.get, s.set, 'd1');
    await runRoundTitles(s.get, s.set, 'd1');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('d1');
    expect(s.state.activeDebate).toMatchObject({ round_titles: TITLES, round_titles_attempt: ATTEMPT });
    expect(s.state.saveDebate).toHaveBeenCalledWith('roundTitles');
  });

  it('an attempt without titles stores the attempt only', async () => {
    run.mockResolvedValue({ round_titles_attempt: { at: ATTEMPT.at, outcome: 'disabled', reason: 'no-model' } });
    const s = store();
    await runRoundTitles(s.get, s.set, 'd1');
    expect(s.state.activeDebate.round_titles).toBeUndefined();
    expect(s.state.activeDebate.round_titles_attempt).toMatchObject({ outcome: 'disabled' });
  });

  it('does not call when titles or an attempt exist, there is no concluding entry, it is a community copy, or no debate is open', async () => {
    for (const s of [
      store({ ...done, round_titles: TITLES }), store({ ...done, round_titles_attempt: ATTEMPT }),
      store({ id: 'd1', transcript: [{ id: 'd1', type: 'statement' }] }), store(done, { communityReadOnly: true }), store(null),
    ]) { __resetRoundTitlesAskedForTests(); await runRoundTitles(s.get, s.set, 'd1'); }
    expect(run).not.toHaveBeenCalled();
  });

  it('a null answer (web, nothing due, or a run in flight) changes nothing and does not save', async () => {
    run.mockResolvedValue(null);
    const s = store();
    await runRoundTitles(s.get, s.set, 'd1');
    expect(s.state.activeDebate).toEqual(done);
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });

  it('drops the result when another debate is open by the time it resolves', async () => {
    let resolve!: (v: unknown) => void;
    run.mockReturnValue(new Promise(r => { resolve = r; }));
    const s = store();
    const p = runRoundTitles(s.get, s.set, 'd1');
    s.state.activeDebate = { id: 'd2', transcript: [] };
    resolve({ round_titles: TITLES, round_titles_attempt: ATTEMPT });
    await p;
    expect(s.state.activeDebate).toEqual({ id: 'd2', transcript: [] });
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });

  it('merges into the CURRENT debate (entries added while the call was out are kept)', async () => {
    let resolve!: (v: unknown) => void;
    run.mockReturnValue(new Promise(r => { resolve = r; }));
    const s = store();
    const p = runRoundTitles(s.get, s.set, 'd1');
    s.state.activeDebate = { ...s.state.activeDebate, transcript: [...done.transcript, { id: 'e9', type: 'statement' }] };
    resolve({ round_titles: TITLES, round_titles_attempt: ATTEMPT });
    await p;
    expect(s.state.activeDebate.transcript).toHaveLength(3);
    expect(s.state.activeDebate.round_titles).toEqual(TITLES);
  });

  it('a rejected promise records a warning and changes nothing', async () => {
    run.mockRejectedValue(new Error('boom'));
    const s = store();
    await expect(runRoundTitles(s.get, s.set, 'd1')).resolves.toBeUndefined();
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', level: 'warn', debate_id: 'd1', component: 'debate-store' });
    expect(s.state.activeDebate).toEqual(done);
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });
});
