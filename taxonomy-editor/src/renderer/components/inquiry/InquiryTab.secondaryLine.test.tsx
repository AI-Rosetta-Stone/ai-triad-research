// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2520 (PI; Quality #7837 test-gap): an Ask a Question Community row has no 'by <contributor>' second line; it keeps 'N verdicts'.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import type { LibraryListPageConfig } from '../shared/LibraryListPage.types';

let captured: LibraryListPageConfig<{ id: string }, { id: string }> | null = null;

vi.mock('../../hooks/useInquiryStore', () => ({
  useInquiryStore: (selector: (s: unknown) => unknown) => selector({
    screen: () => 'list', _stopPolling: vi.fn(), history: [], historyLoading: false, reset: vi.fn(), setQuestion: vi.fn(), openFromHistory: vi.fn(),
    openCommunityResult: vi.fn(), fetchHistory: vi.fn().mockResolvedValue(undefined), openList: vi.fn(), renameHistoryItem: vi.fn(), deleteHistoryItem: vi.fn(),
  }),
}));
vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: (selector: (s: unknown) => unknown) => selector({
    inquiries: [], loading: false, fetchInquiries: vi.fn().mockResolvedValue(undefined), copyItem: vi.fn(), removeItem: vi.fn(), renameItem: vi.fn(),
  }),
}));
vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('./InquiryAskPanel', () => ({ InquiryAskPanel: () => null }));
vi.mock('./InquiryRunningPanel', () => ({ InquiryRunningPanel: () => null }));
vi.mock('./InquiryAnswerPanel', () => ({ InquiryAnswerPanel: () => null }));
vi.mock('./InquiryGettingStarted', () => ({ InquiryGettingStarted: () => null }));
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: ({ config }: { config: LibraryListPageConfig<{ id: string }, { id: string }> }) => { captured = config; return <div data-testid="lib" />; },
}));

const { InquiryTab } = await import('./InquiryTab');
afterEach(() => { cleanup(); captured = null; });

const community = (over: Record<string, unknown>) => ({ id: 'q1', question: 'Q?', created_at: '', updated_at: '', camps: [], verdict_count: 0, community_metadata: { submitted_by_display: 'Pat Example' }, ...over });

describe('Ask a Question rows: no "by <contributor>" line (t/2520)', () => {
  it('a Community row with an author and verdicts shows only "N verdicts"', () => {
    render(<InquiryTab />);
    expect(captured!.secondaryLine(community({ verdict_count: 4 }) as never, 'community')).toBe('4 verdicts');
  });

  it('a Community row with an author and no verdicts has no second line at all', () => {
    render(<InquiryTab />);
    expect(captured!.secondaryLine(community({}) as never, 'community')).toBeNull();
  });

  it('the My tab has none either', () => {
    render(<InquiryTab />);
    expect(captured!.secondaryLine({ id: 'job-1' } as never, 'my')).toBeNull();
  });
});
