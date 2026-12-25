// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3054: fetch on open, only the file's own keys reach the debate, and a pending preview never shows the raw submission.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { renderWithTopic as render, topicWrapper } from '../../../topic/testing';
import { api } from '@bridge';
import type { DebateSession } from '../../../types/debate';
import { mergePublishedDiagnostics, stripRawDiagnostics } from './publishedDiagnostics';
import { useCommunityDiagnostics, resetCommunityDiagnosticsCache } from './useCommunityDiagnostics';
import { PendingDebateDiagnostics } from './PendingDebateDiagnostics';

vi.mock('@bridge', () => ({ api: { loadCommunityDebateDiagnostics: vi.fn(), loadPendingDebateDiagnostics: vi.fn() } }));
const loadPublished = vi.mocked(api.loadCommunityDebateDiagnostics);
const loadPending = vi.mocked(api.loadPendingDebateDiagnostics);

const item = (extra: object = {}) => ({ id: 'd1', community_metadata: {}, diagnostics_status: 'published', transcript: [], ...extra }) as unknown as DebateSession;
const file = { diagnostics: { entries: { e1: { model: 'm' } }, overview: {} }, config: { rounds: 3 } };

beforeEach(() => { vi.clearAllMocks(); resetCommunityDiagnosticsCache(); });

describe('merge and strip', () => {
  it('a key the file does not name cannot reach the debate', () => {
    const merged = mergePublishedDiagnostics(item({ title: 'mine' }), { ...file, title: 'theirs', transcript: ['x'], config: { rounds: 3, model: 'x' } });
    expect(merged.title).toBe('mine');
    expect(merged.transcript).toEqual([]);
    expect(merged.config).toEqual({ rounds: 3 });
  });

  it('strips the raw diagnostics of a pending submission', () => {
    const stripped = stripRawDiagnostics(item({ diagnostics: { entries: {} }, commitments: {}, title: 't' }));
    expect(stripped.diagnostics).toBeUndefined();
    expect(stripped.commitments).toBeUndefined();
    expect(stripped.title).toBe('t');
  });
});

describe('useCommunityDiagnostics', () => {
  it('fetches once for a published community debate and merges the file', async () => {
    loadPublished.mockResolvedValue({ published: true, file });
    const d = item();
    const { result } = renderHook(() => [useCommunityDiagnostics(d), useCommunityDiagnostics(d)]);
    await waitFor(() => expect(result.current[0].state).toBe('idle'));
    expect(result.current[0].debate.diagnostics?.entries.e1).toBeDefined();
    expect(loadPublished).toHaveBeenCalledTimes(1);
  });

  it('does not fetch for the viewer\'s own debate or a copy that published none', () => {
    for (const d of [item({ community_metadata: undefined }), item({ diagnostics_status: 'not_published' }), item({ diagnostics_status: 'over_cap' })]) {
      renderHook(() => useCommunityDiagnostics(d));
    }
    expect(loadPublished).not.toHaveBeenCalled();
  });

  it('a failed load can be retried', async () => {
    loadPublished.mockRejectedValueOnce(new Error('500')).mockResolvedValue({ published: true, file });
    const d = item();
    const { result } = renderHook(() => useCommunityDiagnostics(d));
    await waitFor(() => expect(result.current.state).toBe('error'));
    result.current.retry();
    await waitFor(() => expect(result.current.debate.diagnostics?.entries.e1).toBeDefined());
    expect(loadPublished).toHaveBeenCalledTimes(2);
  });

  it('a file that has since been removed reads as not published', async () => {
    loadPublished.mockResolvedValue({ published: false });
    const d = item();
    const { result } = renderHook(() => useCommunityDiagnostics(d));
    await waitFor(() => expect((result.current.debate as { diagnostics_status?: string }).diagnostics_status).toBe('not_published'));
  });
});

describe('PendingDebateDiagnostics', () => {
  it('shows the preview and never the submission\'s raw diagnostics', async () => {
    loadPending.mockResolvedValue({ published: true, file: { diagnostics: { entries: {}, overview: { total_ai_calls: 7 } } } });
    const raw = item({ diagnostics: { entries: {}, overview: { total_ai_calls: 1, secret: 'RAW-ONLY' } } });
    const { container } = render(<PendingDebateDiagnostics submissionId="s1" debate={raw} onClose={() => {}} />);
    const summary = await screen.findByText('Everything else that would be published (raw)');
    const details = summary.closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(container.textContent).toContain('"total_ai_calls": 7'));
    expect(container.textContent).not.toContain('RAW-ONLY');
    expect(loadPending).toHaveBeenCalledWith('s1');
  });

  it('offers Retry after a failed load', async () => {
    loadPending.mockRejectedValue(new Error('500'));
    render(<PendingDebateDiagnostics submissionId="s1" debate={item()} onClose={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeDefined();
  });
});
