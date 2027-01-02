// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4021: the debate list stays mounted while a draft test is open, so a save must recount its row.

import { describe, it, expect, vi } from 'vitest';

vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { recordSaved } from '../shared/saveSteps';
import type { DebateStore } from '../types';
import type { DebateSession } from '../../../types/debate';

const NOT_STARTED = { total: 1, agenda: 1, read: 0, started: false, clear: false, problems: 0, decided: 0, untested: 0 };

function saved(debate: object): DebateStore['sessions'] {
  let state = { sessions: [{ id: 'd1', title: 'Old', draft: NOT_STARTED }, { id: 'd2', title: 'Other' }] } as unknown as DebateStore;
  recordSaved(change => { state = { ...state, ...(typeof change === 'function' ? change(state) : change) }; },
    { id: 'd1', title: 'New', updated_at: 'now', phase: 'setup', transcript: [], active_povers: ['safetyist'], ...debate } as unknown as DebateSession,
    { caller: 'test' }, 'full');
  return state.sessions;
}

const listed = (answer?: string) => ({ id: 'L1', raised_by: ['safetyist'], ...(answer ? { answer: { kind: answer } } : {}) });
const draftOf = (extra: object) => ({ draft_test: { agenda: ['P1'], parts: [{ id: 'P1', state: 'done', entry_ids: [], text: 'new', debated_text: 'new', ...extra }] } });

describe('recordSaved and a draft test’s row (t/4021)', () => {
  it.each([
    ['a run that finishes', { problems: [listed()] }, { read: 1, started: true, problems: 1, decided: 0 }],
    ['a problem decided', { problems: [listed('kept')] }, { problems: 1, decided: 1 }],
    ['a changed passage not yet tested', { debated_text: 'old', problems: [listed('changed')] }, { decided: 1, untested: 1 }],
    ['a changed passage tested again', { problems: [listed('changed')] }, { decided: 1, untested: 0 }],
  ])('recounts after %s', (_name, part, counts) => {
    const rows = saved(draftOf(part));
    expect(rows[0].draft).toMatchObject(counts);
    expect(rows[1]).toEqual({ id: 'd2', title: 'Other' });
  });

  it('gives an ordinary debate no draft field', () => {
    let state = { sessions: [{ id: 'd1', title: 'Old' }] } as unknown as DebateStore;
    recordSaved(change => { state = { ...state, ...(typeof change === 'function' ? change(state) : change) }; },
      { id: 'd1', title: 'New', transcript: [] } as unknown as DebateSession, { caller: 'test' }, 'full');
    expect(state.sessions[0]).not.toHaveProperty('draft');
  });
});
