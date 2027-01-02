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

describe('recordSaved and a draft test’s row (t/4021)', () => {
  it('counts a finished draft over a not-started row', () => {
    const part = { id: 'P1', state: 'done', entry_ids: [], problems: [{ id: 'L1', raised_by: ['safetyist'], answer: { kind: 'kept' } }] };
    const rows = saved({ draft_test: { agenda: ['P1'], parts: [part] } });
    expect(rows[0].draft).toMatchObject({ read: 1, started: true, problems: 1, decided: 1 });
    expect(rows[1]).toEqual({ id: 'd2', title: 'Other' });
  });
});
