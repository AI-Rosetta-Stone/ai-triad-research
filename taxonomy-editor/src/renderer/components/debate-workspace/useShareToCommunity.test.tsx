// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1316: Share moved under More, so its progress and result live in the hook and <ShareStatus>, beside the More button.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, render, screen, fireEvent } from '@testing-library/react';

const { submitItem, fetchDebates, loadSessions, tax, ask } = vi.hoisted(() => ({ submitItem: vi.fn(), fetchDebates: vi.fn(), loadSessions: vi.fn(), tax: { communityServerUrl: 'https://c' }, ask: vi.fn() }));
vi.mock('../shared/debateSubmit', async (orig) => ({ ...(await orig<typeof import('../shared/debateSubmit')>()), askDebateSubmit: ask, hasDebateDiagnostics: () => true }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('../../hooks/useCommunityStore', () => {
  const state = { submitItem, fetchDebates };
  return { useCommunityStore: Object.assign((sel: (s: unknown) => unknown) => sel(state), { getState: () => state }) };
});
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({ loadSessions }) } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel(tax) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useUserProfile: () => null }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../shared/CommunityShareBanner', () => ({ CommunityShareBanner: ({ onDismiss }: { onDismiss: () => void }) => <button onClick={onDismiss}>banner</button> }));

import { DRAFT_NOT_SHARED } from '../../lib/draftShare';
import { useShareToCommunity, shareMenuItem, shareItemFor, ShareStatus, isAlreadyPublishedError } from './useShareToCommunity';

const DEBATE = { id: 'd1', topic: 't', transcript: [] };

describe('useShareToCommunity (t/1316)', () => {
  beforeEach(() => { vi.clearAllMocks(); ask.mockResolvedValue({}); submitItem.mockResolvedValue({ submissionId: 's0' }); tax.communityServerUrl = 'https://c'; fetchDebates.mockResolvedValue(undefined); loadSessions.mockResolvedValue(undefined); });

  it('submits the debate, goes sharing then success, and the menu item reads Sharing... meanwhile', async () => {
    let resolve!: (v: { submissionId: string }) => void;
    submitItem.mockReturnValue(new Promise<{ submissionId: string }>(r => { resolve = r; }));
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    expect(shareMenuItem(result.current)).toMatchObject({ label: 'Share with Community', disabled: false });
    let p!: Promise<void>;
    act(() => { p = result.current.share(); });
    expect(result.current.state).toBe('sharing');
    expect(shareMenuItem(result.current)).toMatchObject({ label: 'Sharing...', disabled: true });
    await act(async () => { resolve({ submissionId: 'sub-1' }); await p; });
    expect(submitItem).toHaveBeenCalledWith('debate', DEBATE, undefined, {});
    expect(result.current.state).toBe('success');
  });

  it('asks the disclosure first and goes back to idle, submitting nothing, when it is cancelled (t/3055)', async () => {
    ask.mockResolvedValue(null);
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(ask).toHaveBeenCalledWith({ title: 't', isAdmin: false, hasDiagnostics: true });
    expect(submitItem).not.toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
  });

  it('sends the note and the ticked acknowledgement, and shows the too-large notice on over_cap (t/3055)', async () => {
    ask.mockResolvedValue({ note: 'hi', publishDiagnosticsAck: true });
    submitItem.mockResolvedValue({ submissionId: 's9', diagnostics_status: 'over_cap' });
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(submitItem).toHaveBeenCalledWith('debate', DEBATE, 'hi', { publishDiagnosticsAck: true });
    expect(result.current.state).toBe('success');
    expect(result.current.notice).toBe('Submitted without diagnostics: they were too large.');
    render(<ShareStatus controller={result.current} />);
    expect(screen.getByRole('status').textContent).toContain('too large');
    expect(screen.queryByText('banner')).toBeNull();
    act(() => result.current.dismiss());
    expect(result.current.notice).toBeNull();
  });

  it('a failure keeps a readable reason (error prefixes stripped) and can be dismissed', async () => {
    submitItem.mockRejectedValue(new Error('Error: Error: Server said no'));
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe('Server said no');
    act(() => result.current.dismiss());
    expect(result.current.state).toBe('idle');
    expect(result.current.error).toBeNull();
  });

  it('on desktop without a Community Server URL Share is disabled with the settings hint', () => {
    (window as unknown as { electronAPI: object }).electronAPI = {};
    tax.communityServerUrl = '';
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    expect(shareMenuItem(result.current)).toMatchObject({ disabled: true, title: 'Set Community Server URL in Settings first' });
    delete (window as unknown as { electronAPI?: object }).electronAPI;
  });

  it('ShareStatus renders nothing while idle, the banner on success and a dismissible failure line on error', async () => {
    submitItem.mockResolvedValue('ok');
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    const { container, rerender } = render(<ShareStatus controller={result.current} />);
    expect(container.textContent).toBe('');
    await act(async () => { await result.current.share(); });
    rerender(<ShareStatus controller={result.current} />);
    expect(screen.getByText('banner')).toBeInTheDocument();
    submitItem.mockRejectedValue(new Error('boom'));
    await act(async () => { await result.current.share(); });
    rerender(<ShareStatus controller={result.current} />);
    expect(screen.getByText('Failed: boom', { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
  });
});

describe('Share never submits the restore point (t/2473)', () => {
  it('passes the debate without restore_point to submitItem', async () => {
    submitItem.mockResolvedValue('s1');
    const withPoint = { ...DEBATE, restore_point: { taken_at: 't', session: { secret: 'deleted text' } } };
    const { result } = renderHook(() => useShareToCommunity(withPoint as never));
    await act(async () => { await result.current.share(); });
    const sent = submitItem.mock.calls[0][1] as Record<string, unknown>;
    expect('restore_point' in sent).toBe(false);
    expect(sent.id).toBe('d1');
  });
});

describe('shareItemFor (t/2468)', () => {
  beforeEach(() => { tax.communityServerUrl = 'https://c'; });

  it('offers Share with Community for the viewer\'s own debate', () => {
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    expect(shareItemFor(DEBATE, result.current)).toMatchObject({ label: 'Share with Community' });
  });

  it('removes the item, not disables it, for a published community debate and for a copy of one', () => {
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    expect(shareItemFor({ ...DEBATE, community_metadata: { id: 'c1' } }, result.current)).toBeUndefined();
    expect(shareItemFor({ ...DEBATE, copied_from_community: 'c1' }, result.current)).toBeUndefined();
  });

  // t/2504: a 409 on re-share means the debate is already a community item; the stale Share offers go away once the lists are re-read.
  it('a 409 already-community-item refreshes the debate list and the community list, and still shows the failure', async () => {
    submitItem.mockRejectedValue(Object.assign(new Error('This debate is already a community item'), { httpStatus: 409 }));
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(loadSessions).toHaveBeenCalledTimes(1);
    expect(fetchDebates).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('error');
  });

  it('a 409 carrying only the web bridge status and the code in its problem text also refreshes', async () => {
    submitItem.mockRejectedValue(Object.assign(new Error('Submit failed'), { httpStatus: 409, problem: '{"code":"already-submitted"}' }));
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(loadSessions).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the desktop IPC text', new Error("Error invoking remote method 'community-submit': Error: Already shared to the community. (already-submitted)")],
    ['the web 409', Object.assign(new Error('Submit failed: 409'), { httpStatus: 409, problem: '{"code":"already-community-item"}' })],
  ])('t/3678: a repeat share shows the plain line, not %s', async (_name, err) => {
    submitItem.mockRejectedValue(err);
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(result.current.error).toBe('This debate is already in the community.');
    const { container, unmount } = render(<ShareStatus controller={result.current} />);
    expect(container.querySelector('.debate-share-error')?.firstChild?.textContent).toBe('This debate is already in the community.');
    expect(container.textContent).not.toContain('Failed:');
    unmount();
  });

  it('any other failure does not refresh the lists', async () => {
    submitItem.mockRejectedValue(new Error('Server said no'));
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(loadSessions).not.toHaveBeenCalled();
    expect(fetchDebates).not.toHaveBeenCalled();
  });

  it('a refresh that itself fails does not break the share failure state', async () => {
    submitItem.mockRejectedValue(new Error('This debate is already a community item'));
    loadSessions.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useShareToCommunity(DEBATE));
    await act(async () => { await result.current.share(); });
    expect(result.current.state).toBe('error');
  });

  it('isAlreadyPublishedError tells a duplicate refusal from an unrelated 409 or error', () => {
    expect(isAlreadyPublishedError(new Error('already-community-item'))).toBe(true);
    expect(isAlreadyPublishedError({ httpStatus: 409, message: 'Submission already approved by community' })).toBe(true);
    expect(isAlreadyPublishedError({ httpStatus: 409, message: 'save_in_progress' })).toBe(false);
    expect(isAlreadyPublishedError(null)).toBe(false);
  });
});

describe('a Test my draft debate (t/3811)', () => {
  beforeEach(() => { vi.clearAllMocks(); ask.mockResolvedValue({}); tax.communityServerUrl = 'https://c'; });
  const DRAFT = { ...DEBATE, use: 'test_draft' };

  it('has a Share item that is off and says why, and share() sends nothing', async () => {
    const { result } = renderHook(() => useShareToCommunity(DRAFT));
    expect(shareItemFor(DRAFT, result.current)).toMatchObject({ disabled: true, title: DRAFT_NOT_SHARED });
    await act(async () => { await result.current.share(); });
    expect(ask).not.toHaveBeenCalled();
    expect(submitItem).not.toHaveBeenCalled();
    render(<ShareStatus controller={result.current} />);
    expect(screen.getByText(DRAFT_NOT_SHARED, { exact: false }).textContent).not.toContain('Failed:');
  });

  it('an ordinary debate, with another use, still shares', async () => {
    submitItem.mockResolvedValue({ submissionId: 's1' });
    const { result } = renderHook(() => useShareToCommunity({ ...DEBATE, use: 'teach_argument' } as typeof DEBATE));
    await act(async () => { await result.current.share(); });
    expect(submitItem).toHaveBeenCalledTimes(1);
  });
});

