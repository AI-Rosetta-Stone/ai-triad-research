// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804: the debate's Share icon runs Share with Community: non-admin submits for review, admin publishes at once, a guest cannot, errors are
// recorded and surface readable.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('@bridge', () => ({ isElectronMode: () => false, api: {} }));

const submitItem = vi.fn();
const approveSubmission = vi.fn();
vi.mock('../hooks/useCommunityStore', () => ({ useCommunityStore: { getState: () => ({ submitItem, approveSubmission }) } }));
let active: { id: string } | null = { id: 'd1' };
vi.mock('../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({ activeDebate: active }) } }));
let flags: Record<string, boolean> = {};
vi.mock('../hooks/useFeatureFlags', () => ({ useFeatureFlagStore: { getState: () => ({ flags }) } }));
let serverUrl = '';
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ communityServerUrl: serverUrl }) } }));
let anonymous = false;
vi.mock('../bridge/sessionAnonymity', () => ({ isSessionAnonymous: () => anonymous }));

// t/3055: the dialog's answer. Null is Cancel.
const ask = vi.hoisted(() => vi.fn());
vi.mock('../components/shared/debateSubmit', async orig => ({ ...await orig<object>(), askDebateSubmit: ask, hasDebateDiagnostics: () => true }));
import './debatePublisher';
import { getPlacePublisher } from './shareProvider';
import type { PlaceInfo } from './types';

const place = (id: string): PlaceInfo => ({ tool: 'debate', placeKey: `debate:${id}`, path: `/debate/${id}`, label: 'L', crumbs: [] });
const publisher = (id = 'd1') => getPlacePublisher(place(id))!;

beforeEach(() => {
  ask.mockReset().mockResolvedValue({});
  record.mockClear(); submitItem.mockReset(); approveSubmission.mockReset();
  active = { id: 'd1' }; flags = {}; anonymous = false; serverUrl = '';
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  submitItem.mockResolvedValue({ submissionId: 'sub-1' });
});

describe('the debate publisher', () => {
  it('is registered for a debate item and not for the library', () => {
    expect(publisher().label).toBe('Share with Community');
    expect(getPlacePublisher(place('none'))).toBeNull();
  });

  it('non-admin: submits the debate for review and says so', async () => {
    expect(publisher().unavailableReason()).toBeNull();
    await expect(publisher().publish()).resolves.toBe('Submitted for review');
    expect(submitItem).toHaveBeenCalledWith('debate', { id: 'd1' }, undefined, {});
    expect(approveSubmission).not.toHaveBeenCalled();
  });

  it('never submits the restore point: it holds deleted debate text (t/2473, Quality carry-over on #7813)', async () => {
    (active as Record<string, unknown>).restore_point = { taken_at: 't', session: { secret: 'deleted text' } };
    await publisher().publish();
    const sent = submitItem.mock.calls[0][1] as Record<string, unknown>;
    expect('restore_point' in sent).toBe(false);
    expect(sent.id).toBe('d1');
  });

  it('never submits the private answers of Test my draft (t/3772)', async () => {
    (active as Record<string, unknown>).author_private = { decides: 'ZZPRIVATE-WHO', fixed: 'ZZPRIVATE-FIXED' };
    await publisher().publish();
    expect(JSON.stringify(submitItem.mock.calls[0][1])).not.toContain('ZZPRIVATE');
  });

  it('does not share a Test my draft debate at all, and says why (t/3811)', async () => {
    (active as Record<string, unknown>).use = 'test_draft';
    expect(publisher().unavailableReason()).toContain('Test my draft');
    await expect(publisher().publish()).rejects.toThrow('Test my draft');
    expect(submitItem).not.toHaveBeenCalled();
  });

  it('admin: one submit call, no approve call (the server approves it, t/3076), and the toast says published', async () => {
    flags = { 'permission-admin-features': true };
    await expect(publisher().publish()).resolves.toBe('Published to the community');
    expect(submitItem).toHaveBeenCalledTimes(1);
    expect(approveSubmission).not.toHaveBeenCalled();
  });

  it('a guest cannot publish: the reason is sign in; so is a debate that is not the open one', () => {
    anonymous = true;
    expect(publisher().unavailableReason()).toBe('Sign in to share this.');
    anonymous = false;
    active = { id: 'other' };
    expect(publisher().unavailableReason()).toBe('Sign in to share this.');
  });

  it('a failed submit is recorded and surfaces a readable message', async () => {
    submitItem.mockRejectedValue(new Error("Error: Error invoking remote method 'community:submit': Server said no"));
    await expect(publisher().publish()).rejects.toThrow('Server said no');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'location-bar' }));
  });

  it('a debate that is no longer open cannot be published', async () => {
    active = null;
    await expect(publisher().publish()).rejects.toThrow('not open any more');
  });

  describe('on the desktop', () => {
    beforeEach(() => { (window as unknown as { electronAPI: unknown }).electronAPI = {}; });

    it('without a Community server URL the reason is to set it, and a guest flag does not matter', () => {
      expect(publisher().unavailableReason()).toBe('Set Community Server URL in Settings first.');
      serverUrl = 'https://community.example';
      expect(publisher().unavailableReason()).toBeNull();
    });

    it('an admin flag never auto-approves on the desktop: the submission goes to review', async () => {
      serverUrl = 'https://community.example';
      flags = { 'permission-admin-features': true };
      await expect(publisher().publish()).resolves.toBe('Submitted for review');
      expect(approveSubmission).not.toHaveBeenCalled();
    });
  });

  it('strips the Error: and remote-method prefixes from a failure, and says Unknown error when nothing is left', async () => {
    submitItem.mockRejectedValueOnce(new Error('Error: Error: Quota exceeded'));
    await expect(publisher().publish()).rejects.toThrow(/^Quota exceeded$/);
    submitItem.mockRejectedValueOnce(new Error("Error invoking remote method 'community:submit': Server said no"));
    await expect(publisher().publish()).rejects.toThrow(/^Server said no$/);
    submitItem.mockRejectedValueOnce(new Error(''));
    await expect(publisher().publish()).rejects.toThrow(/^Unknown error$/);
  });
});

describe('the diagnostics acknowledgement (t/3055)', () => {
  const publish = () => publisher().publish();

  it('cancel submits nothing', async () => {
    ask.mockResolvedValue(null);
    await expect(publish()).resolves.toBeNull();
    expect(submitItem).not.toHaveBeenCalled();
  });

  it('a ticked box sends the acknowledgement and the note; over the size limit says so', async () => {
    ask.mockResolvedValue({ note: 'for review', publishDiagnosticsAck: true });
    submitItem.mockResolvedValue({ submissionId: 'sub-1', diagnostics_status: 'over_cap' });
    await expect(publish()).resolves.toBe('Submitted without diagnostics: they were too large.');
    expect(submitItem).toHaveBeenCalledWith('debate', expect.anything(), 'for review', { publishDiagnosticsAck: true });
  });
});
