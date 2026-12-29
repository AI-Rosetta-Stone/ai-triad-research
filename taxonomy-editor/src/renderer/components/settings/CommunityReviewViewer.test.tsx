import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@bridge', () => ({
  api: {
    adminReviewDetail: vi.fn(),
    adminReviewAction: vi.fn(),
    trackEvent: vi.fn(),
  },
}));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));
vi.mock('@lib/electron-shared/povMeta', () => ({
  POV_META: {
    accelerationist: { color: '#ef4444', label: 'Accelerationist' },
    safetyist: { color: '#3b82f6', label: 'Safetyist' },
    skeptic: { color: '#22c55e', label: 'Skeptic' },
  },
}));

vi.mock('../debate-diagnostics', () => ({
  PendingDebateDiagnostics: ({ submissionId, debate, onClose }: { submissionId: string; debate: unknown; onClose: () => void }) => (
    <div data-testid="diagnostics-preview">{submissionId} {(debate as { id?: string })?.id}<button onClick={onClose}>Close</button></div>
  ),
}));

import { api } from '@bridge';
import { CommunityReviewViewer } from './CommunityReviewViewer';

const MOCK_DETAIL = {
  submissionId: 'sub-abc',
  type: 'debate',
  submitter: 'user@test.com',
  submittedAt: '2026-01-01T00:00:00Z',
  preview: 'Test debate preview',
  metadata: {},
  sanitization: { willStrip: [], willAdd: [] },
};

describe('CommunityReviewViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.adminReviewDetail).mockResolvedValue(MOCK_DETAIL);
    vi.mocked(api.adminReviewAction).mockResolvedValue(undefined);
  });

  const refusal = (line: string) =>
    new Error(`POST /api/admin/review/action failed with HTTP 409: {"error":"${line}"}`);

  it.each([
    ['Promote', 'This was already approved.'],
    ['Reject', 'This was already rejected.'],
  ])('says so and reloads the list when %s hits an already-decided item (t/3687)', async (button, line) => {
    const user = userEvent.setup();
    const onActionComplete = vi.fn();
    vi.mocked(api.adminReviewAction).mockRejectedValueOnce(refusal(line));
    render(<CommunityReviewViewer groupId="group-1" onActionComplete={onActionComplete} />);
    await screen.findByRole('button', { name: button });
    if (button === 'Reject') await user.type(screen.getByPlaceholderText('Rejection reason…'), 'off topic');
    await user.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(screen.getByText(line)).toBeInTheDocument());
    expect(onActionComplete).toHaveBeenCalledWith(line);
    expect(screen.queryByText(/^Error:/)).not.toBeInTheDocument();
  });

  it('knows a desktop refusal by its sentence, which carries no HTTP status (t/3691)', async () => {
    const user = userEvent.setup();
    const onActionComplete = vi.fn();
    vi.mocked(api.adminReviewAction).mockRejectedValueOnce(
      new Error("Error invoking remote method 'admin-review-action': Error: This was already rejected."),
    );
    render(<CommunityReviewViewer groupId="group-1" onActionComplete={onActionComplete} />);
    await user.click(await screen.findByRole('button', { name: 'Promote' }));
    await waitFor(() => expect(screen.getByText('This was already rejected.')).toBeInTheDocument());
    expect(onActionComplete).toHaveBeenCalledWith('This was already rejected.');
  });

  it('shows generic error toast when promote returns a non-409 HTTP error', async () => {
    const user = userEvent.setup();
    vi.mocked(api.adminReviewAction).mockRejectedValueOnce(new Error('POST action failed: HTTP 500'));
    render(<CommunityReviewViewer groupId="group-1" />);
    await screen.findByRole('button', { name: 'Promote' });
    await user.click(screen.getByRole('button', { name: 'Promote' }));
    await waitFor(() => expect(screen.getByText(/Error:/)).toBeInTheDocument());
    expect(screen.queryByText(/already/i)).not.toBeInTheDocument();
  });

  // t/2462: a system entry says the debate role it plays, never "System"; a camp keeps its name.
  it('labels a transcript by debate role: no "System" anywhere, camps keep their names', async () => {
    vi.mocked(api.adminReviewDetail).mockResolvedValue({
      ...MOCK_DETAIL,
      transcriptPreview: [
        { speaker: 'system', type: 'opening', content: 'o' },
        { speaker: 'system', type: 'synthesis', content: 's' },
        { speaker: 'system', type: 'fact-check', content: 'f' },
        { speaker: 'system', type: 'mystery_kind', content: 'm' },
        { speaker: 'safetyist', type: 'statement', content: 'c' },
      ],
    });
    render(<CommunityReviewViewer groupId="group-1" />);
    await screen.findByText(/Transcript \(5 entries\)/);
    const speakers = Array.from(document.querySelectorAll('.crv-transcript-speaker')).map((e) => e.textContent);
    expect(speakers).toEqual(['Moderator', 'Rapporteur', 'Fact-checker', 'Debate note', 'Safetyist']);
    expect(screen.queryByText('System')).not.toBeInTheDocument();
  });
});

describe('CommunityReviewViewer: AI diagnostics (t/3081)', () => {
  const show = async (extra: object) => {
    vi.clearAllMocks();
    vi.mocked(api.adminReviewDetail).mockResolvedValue({ ...MOCK_DETAIL, ...extra });
    render(<CommunityReviewViewer groupId="group-1" />);
    await screen.findByRole('button', { name: 'Promote' });
  };
  afterEach(cleanup);

  it('marks a submission that carries diagnostics and opens the preview, ahead of Promote', async () => {
    await show({ publishDiagnosticsAck: true, debate: { id: 'd1' } });
    const open = screen.getByRole('button', { name: 'Open diagnostics' });
    expect(screen.getByText('Carries AI diagnostics')).toBeInTheDocument();
    expect(open.compareDocumentPosition(screen.getByRole('button', { name: 'Promote' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.setup().click(open);
    expect(screen.getByTestId('diagnostics-preview')).toHaveTextContent('sub-abc d1');
    expect(screen.getByTestId('diagnostics-preview').parentElement).toHaveFocus();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close' }));
    expect(open).toHaveFocus();
  });

  it('shows neither when the submitter did not tick the box', async () => {
    await show({ publishDiagnosticsAck: false });
    expect(screen.queryByText('Carries AI diagnostics')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open diagnostics' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says it cannot tell when the server does not say', async () => {
    await show({});
    expect(screen.getByRole('alert')).toHaveTextContent('tell whether this submission carries AI diagnostics');
  });
});
