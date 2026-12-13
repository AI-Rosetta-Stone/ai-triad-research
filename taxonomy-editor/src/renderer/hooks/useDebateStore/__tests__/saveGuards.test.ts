// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590 step 5: saveGuards.ts pinned directly (the CI mutation gate found the viewer-window caller list and the log key unpinned).
// While another window holds the run lease, an AUTOMATIC save skips quietly and a user edit tells the user; each automatic caller
// name and prefix is part of that contract (a missing one shows a false "your change wasn't saved" notice, t/3917).
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockRecords: Array<Record<string, unknown>> = [];
const mockLeaseHolder = vi.fn<(id: string) => unknown>(() => null);
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (e: Record<string, unknown>) => { mockRecords.push(e); } }) }));
vi.mock('../../usePromptConfigStore', () => ({ usePromptConfigStore: { getState: () => ({ exportSessionConfig: () => ({}) }) } }));
vi.mock('../shared/debateRunLease', () => ({ getRemoteRunLeaseHolder: (id: string) => mockLeaseHolder(id) }));

import { saveIsRefused } from '../shared/saveGuards';

const debate = (id = 'd1') => ({ id }) as never;
const free = { _saveInFlight: false, communityReadOnly: false };
const holder = (windowId = 'w1', startedAt = 1) => ({ windowId, startedAt, caller: 'runDebate' });

beforeEach(() => { mockRecords.length = 0; mockLeaseHolder.mockReset(); mockLeaseHolder.mockReturnValue(null); });

const BACKGROUND = [
  'auto-save', 'DebateWorkspace:autoSave', 'coalesced-followup', 'breaker-cooldown-retry', 'compressOldTranscript',
  'loadDebate:interrupted_turn_recovery', 'news-report-save-retry', 'synthesis-complete', 'updatePhase',
  'crossRespond:turn-3', 'runOpeningStatements:acc', 'extractClaimsAndUpdateAN', 'extractTopicScope',
];

describe('a viewer window (another window holds the run lease)', () => {
  it.each(BACKGROUND)('skips the automatic save %s without telling the user', (caller) => {
    mockLeaseHolder.mockReturnValue(holder());
    const set = vi.fn();
    expect(saveIsRefused(debate(`bg-${caller}`), free, caller, set)).toBe(true); // a fresh id each: the skip is logged once per key
    expect(set).not.toHaveBeenCalled();
    expect(mockRecords[0]).toMatchObject({ type: 'state.save', data: { caller, user_edit: false } });
  });

  it.each(['rename', 'DebateWorkspace:editTitle', 'zzz-auto-save', 'crossRespondX'])('skips the user edit %s and tells the user', (caller) => {
    mockLeaseHolder.mockReturnValue(holder());
    const set = vi.fn();
    expect(saveIsRefused(debate(), free, caller, set)).toBe(true);
    expect(set).toHaveBeenCalledWith({ debateError: expect.stringContaining("wasn't saved") });
    expect(mockRecords[0]).toMatchObject({ data: { caller, user_edit: true } });
  });

  it('logs an automatic skip once per (debate, holder run); a different holder run logs again', () => {
    mockLeaseHolder.mockReturnValue(holder('w-once', 5));
    saveIsRefused(debate('once'), free, 'auto-save', vi.fn());
    saveIsRefused(debate('once'), free, 'auto-save', vi.fn());
    expect(mockRecords.length).toBe(1);
    mockLeaseHolder.mockReturnValue(holder('w-once', 6));
    saveIsRefused(debate('once'), free, 'auto-save', vi.fn());
    expect(mockRecords.length).toBe(2);
  });

  it('keys the log by debate id, window and start as separate parts (a joined collision is not one key)', () => {
    mockLeaseHolder.mockReturnValueOnce(holder('c', 7)).mockReturnValueOnce(holder('bzzzc', 7));
    saveIsRefused(debate('azzzb'), free, 'auto-save', vi.fn());
    saveIsRefused(debate('a'), free, 'auto-save', vi.fn());
    expect(mockRecords.length).toBe(2);
    mockLeaseHolder.mockReturnValueOnce(holder('9', 1)).mockReturnValueOnce(holder('9:1', 1));
    saveIsRefused(debate('k:'), free, 'auto-save', vi.fn());
    saveIsRefused(debate('k'), free, 'auto-save', vi.fn());
    expect(mockRecords.length).toBe(4);
  });
});

describe('no refusal', () => {
  it('returns exactly false when nothing refuses the save', () => {
    expect(saveIsRefused(debate(), free, 'auto-save', vi.fn())).toBe(false);
  });
});
