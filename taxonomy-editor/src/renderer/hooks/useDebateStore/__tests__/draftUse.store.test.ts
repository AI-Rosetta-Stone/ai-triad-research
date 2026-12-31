// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3772: createDebate saves the use and the author's private answers on the debate, and logs neither answer (t/3770#2).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import type { DebateSession } from '@lib/debate/types';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, setEventContext: vi.fn() }) }));

// A model that passed its test: the desktop build refuses a draft on any other (t/3868, t/3885).
const ALLOWED = 'claude-sonnet-5-6';

describe('createDebate (t/3772)', () => {
  beforeEach(() => { record.mockClear(); mockApi.saveDebateSession.mockClear(); mockApi.trackEvent.mockClear(); });

  it('sends the draft\u2019s first line to no analytics event and no log (t/3809)', async () => {
    await useDebateStore.getState().createDebate('Discuss: ZZDRAFT first line', ['accelerationist', 'safetyist'], false, 'document', 'ZZDRAFT.md', 'ZZDRAFT first line', ALLOWED, undefined, undefined, undefined, { use: 'test_draft' });
    expect(mockApi.trackEvent).toHaveBeenCalledWith('debate_start', 'debate', expect.objectContaining({ topic: 'Test my draft' }));
    expect(JSON.stringify([record.mock.calls, mockApi.trackEvent.mock.calls])).not.toContain('ZZDRAFT');
  });

  it('saves use and author_private, and records neither private answer', async () => {
    await useDebateStore.getState().createDebate('Discuss: my draft', ['accelerationist', 'safetyist'], false, 'document', '', 'The draft.', ALLOWED, undefined, undefined, undefined,
      { use: 'test_draft', authorPrivate: { decides: 'ZZPRIVATE-WHO', fixed: 'ZZPRIVATE-FIXED' } });
    const saved = mockApi.saveDebateSession.mock.calls[0][0] as DebateSession;
    expect(saved.use).toBe('test_draft');
    expect(saved.author_private).toEqual({ decides: 'ZZPRIVATE-WHO', fixed: 'ZZPRIVATE-FIXED' });
    expect(record).toHaveBeenCalled();
    expect(JSON.stringify(record.mock.calls)).not.toContain('ZZPRIVATE');
  });
});
