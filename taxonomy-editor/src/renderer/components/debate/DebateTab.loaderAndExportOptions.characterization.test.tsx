// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2555 (TL ruling (c), p/374#302): characterization pins, written against main BEFORE DebateTab.tsx is split by concern, for
// the two stateful parts of the code that moves:
//   1. CommunityDebateDetail's loader: the not-found and failure paths (texts and the recorder entry), the loading state, the
//      error reset when the load re-runs, the cancel on unmount, and the busy view's "Open in a new window now" on desktop;
//   2. the Export Options dialog: its title per format, the defaults, loading saved options (and a corrupt entry), saving them on
//      Export (and a failing save), the reasoning box's dependence on the taxonomy box, and Cancel.
// Scaffold mirrors DebateTab.communityInPlace.test.tsx (a real zustand debate store); the flight recorder is captured.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, within, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { registerRun, __resetRunningSignalForTest } from '../../navigation/runningSignal';
import { absolutePageAddress } from '../../lib/siteAddress';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  })),
});

const h = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  exportFormat: 'json',
}));

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: false }), useUserProfile: () => null }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'phone' }));

const OWN_DEBATE = { id: 'own-1', title: 'My running debate', transcript: [] };
const COMMUNITY_SESSION = { id: 'cd-1', title: 'A community debate', transcript: [], phase: 'closed' };

vi.mock('../../hooks/useDebateStore', async () => {
  const { create } = await import('zustand');
  const store = create<Record<string, unknown>>(() => ({}));
  const reset = () => store.setState({
    sessions: [],
    sessionsLoading: false,
    loadSessions: vi.fn().mockResolvedValue(undefined),
    activeDebateId: null,
    activeDebate: null,
    debateGenerating: null,
    communityReadOnly: false,
    loadDebate: vi.fn(),
    deleteDebate: vi.fn(),
    renameDebate: vi.fn(),
    setActiveCommunityDebate: vi.fn(),
    loadDebateFromData: vi.fn((raw: { id: string }) => store.setState({ activeDebate: raw, activeDebateId: raw.id, communityReadOnly: true })),
  }, true);
  reset();
  return { useDebateStore: Object.assign(store, { __reset: reset }) };
});
import { useDebateStore } from '../../hooks/useDebateStore';
const debateStore = useDebateStore as unknown as {
  setState: (s: Record<string, unknown>) => void;
  getState: () => Record<string, unknown>;
  __reset: () => void;
};

const COMMUNITY_DEBATE = {
  id: 'cd-1', title: 'A community debate', created_at: '2026-01-01', updated_at: '2026-01-01',
  community_metadata: { submitted_by_display: 'Ada', submitted_at: '2026-10-28T15:25:00Z', approved_at: '2026-10-28T15:25:00Z', original_id: 'x' },
};

vi.mock('../../hooks/useCommunityStore', () => ({
  useCommunityStore: () => ({ debates: [COMMUNITY_DEBATE], loading: false, fetchDebates: vi.fn().mockResolvedValue(undefined), copyItem: vi.fn() }),
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => ({ toolbarPanel: null }) }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));

const bridge = vi.hoisted(() => ({
  loadCommunityDebateSession: vi.fn(),
  exportDebateToFile: vi.fn(),
}));
vi.mock('@bridge', () => ({
  api: {
    getDebateQuotaStatus: vi.fn(),
    openDebateWindow: vi.fn(),
    loadDebateSession: vi.fn(),
    loadCommunityDebateSession: bridge.loadCommunityDebateSession,
    submitToCommunity: vi.fn(),
    exportDebateToFile: bridge.exportDebateToFile,
    openExternal: vi.fn(),
  },
  isElectronMode: () => false,
}));

vi.mock('./NewDebateDialog', () => ({ NewDebateDialog: () => null }));
vi.mock('../debate-workspace', () => ({
  DebateWorkspace: ({ onExport }: { onExport: (f?: string) => void }) => (
    <div data-testid="workspace"><button type="button" onClick={() => onExport(h.exportFormat)}>Export</button></div>
  ),
}));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: () => null }));
vi.mock('../chat/PromptsPanel', () => ({ PromptDetailPanel: () => null }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({ ToolbarPaneRenderer: () => null, isFullWidthPanel: () => false, PhoneToolClose: () => null }));
vi.mock('../shared/LineageDetailView', () => ({ LineageDetailView: () => null }));
vi.mock('../analysis/ParameterHistoryPanel', () => ({ ParameterHistoryPanel: () => null }));

import { DebateTab } from './DebateTab';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser'; // t/2778: the export asks with the document topic's camps
// t/2778: DebateTab reads useTopic() (an export's camps), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const STORAGE_KEY = 'debate-export-options';

async function openTheCommunityDebate() {
  const user = userEvent.setup();
  const view = render(<DebateTab />);
  await user.click(screen.getByRole('tab', { name: /^Community/ }));
  const row = within(screen.getByRole('list')).getAllByRole('listitem').find(li => /A community debate/.test(li.textContent ?? ''));
  await user.click(row!);
  return { user, view };
}

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const originalUserAgent = navigator.userAgent;

beforeEach(() => {
  window.location.hash = '';
  h.records.length = 0;
  h.exportFormat = 'json';
  localStorage.clear();
  debateStore.__reset();
  __resetRunningSignalForTest();
  bridge.loadCommunityDebateSession.mockReset().mockResolvedValue(COMMUNITY_SESSION);
  bridge.exportDebateToFile.mockReset().mockResolvedValue({ cancelled: true });
  Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true });
});

afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: originalUserAgent, configurable: true });
  __resetRunningSignalForTest();
  vi.restoreAllMocks();
});

describe('CommunityDebateDetail loader (t/2555 pins)', () => {
  it('a not-found reply shows the removed message under the title and loads nothing', async () => {
    bridge.loadCommunityDebateSession.mockResolvedValue({ found: false });
    await openTheCommunityDebate();
    const msg = await screen.findByText('Debate not found — it may have been removed.');
    expect(msg).toHaveClass('debate-tab-error-text');
    const box = msg.closest('.debate-detail-summary')!;
    expect(box).toHaveClass('debate-detail-error-state');
    expect(within(box as HTMLElement).getByRole('heading', { name: 'A community debate' })).toHaveClass('debate-detail-title');
    expect(debateStore.getState().loadDebateFromData).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading debate...')).not.toBeInTheDocument();
  });

  it('a reply with found: true is loaded like any other session', async () => {
    const raw = { ...COMMUNITY_SESSION, found: true };
    bridge.loadCommunityDebateSession.mockResolvedValue(raw);
    await openTheCommunityDebate();
    expect(await screen.findByTestId('workspace')).toBeInTheDocument();
    expect(debateStore.getState().loadDebateFromData).toHaveBeenCalledWith(raw, { readOnly: true });
  });

  it('a failed load records one system.error and shows "Could not load debate."', async () => {
    const err = new TypeError('network down');
    bridge.loadCommunityDebateSession.mockRejectedValue(err);
    await openTheCommunityDebate();
    expect(await screen.findByText('Could not load debate.')).toHaveClass('debate-tab-error-text');
    expect(h.records.filter(r => r.component === 'community-debate-detail')).toEqual([{
      type: 'system.error',
      component: 'community-debate-detail',
      level: 'error',
      message: 'Failed to load community debate detail',
      error: { name: 'TypeError', message: String(err), stack: err.stack },
    }]);
    expect(screen.queryByText('Loading debate...')).not.toBeInTheDocument();
  });

  it('a rejection with no name records the name "Error"', async () => {
    bridge.loadCommunityDebateSession.mockRejectedValue({ message: 'odd' });
    await openTheCommunityDebate();
    await screen.findByText('Could not load debate.');
    expect((h.records.find(r => r.component === 'community-debate-detail')!.error as Record<string, unknown>).name).toBe('Error');
  });

  it('shows "Loading debate..." under the title while the load is pending', async () => {
    const d = deferred<unknown>();
    bridge.loadCommunityDebateSession.mockReturnValue(d.promise);
    await openTheCommunityDebate();
    const loading = await screen.findByText('Loading debate...');
    expect(loading).toHaveClass('debate-tab-loading-text');
    expect(loading.closest('.debate-detail-summary')).toHaveClass('debate-detail-loading-state');
    await act(async () => { d.resolve(COMMUNITY_SESSION); });
    expect(await screen.findByTestId('workspace')).toBeInTheDocument();
    expect(screen.queryByText('Loading debate...')).not.toBeInTheDocument();
  });

  it('a reply that arrives after unmount is dropped: nothing loaded, nothing recorded', async () => {
    const ok = deferred<unknown>();
    bridge.loadCommunityDebateSession.mockReturnValue(ok.promise);
    const first = await openTheCommunityDebate();
    await screen.findByText('Loading debate...');
    first.view.unmount();
    await act(async () => { ok.resolve(COMMUNITY_SESSION); });
    expect(debateStore.getState().loadDebateFromData).not.toHaveBeenCalled();

    debateStore.__reset();
    const bad = deferred<unknown>();
    bridge.loadCommunityDebateSession.mockReturnValue(bad.promise);
    const second = await openTheCommunityDebate();
    await screen.findByText('Loading debate...');
    second.view.unmount();
    await act(async () => { bad.reject(new Error('late')); });
    expect(h.records.filter(r => r.component === 'community-debate-detail')).toEqual([]);
  });

  it('when the load re-runs after a run ends, the earlier error is cleared and the debate loads', async () => {
    bridge.loadCommunityDebateSession.mockRejectedValueOnce(new Error('first try fails'));
    await openTheCommunityDebate();
    await screen.findByText('Could not load debate.');

    let finish!: (o: 'done') => void;
    act(() => { finish = registerRun('debate', OWN_DEBATE.id, OWN_DEBATE.title); });
    expect(await screen.findByText(/Your debate is still running/)).toBeInTheDocument();

    act(() => finish('done'));
    expect(await screen.findByTestId('workspace')).toBeInTheDocument();
    expect(screen.queryByText('Could not load debate.')).not.toBeInTheDocument();
    expect(bridge.loadCommunityDebateSession).toHaveBeenCalledTimes(2);
  });

  it('on desktop, "Open in a new window now" opens the community popout in a new tab', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    debateStore.setState({ activeDebate: OWN_DEBATE, activeDebateId: OWN_DEBATE.id });
    act(() => { registerRun('debate', OWN_DEBATE.id, OWN_DEBATE.title); });
    const { user } = await openTheCommunityDebate();
    await user.click(await screen.findByRole('button', { name: 'Open in a new window now' }));
    expect(open).toHaveBeenCalledWith(`${absolutePageAddress('/')}#debate-window?id=cd-1&source=community`, '_blank');
  });
});

describe('Export Options dialog (t/2555 pins)', () => {
  async function openDialog(format: string) {
    h.exportFormat = format;
    const { user } = await openTheCommunityDebate();
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    const dialog = await screen.findByRole('dialog');
    const boxes = within(dialog).getAllByRole('checkbox') as HTMLInputElement[];
    return { user, dialog, taxonomy: boxes[0], reasoning: boxes[1] };
  }

  it('Markdown gets the titled option dialog with both option labels', async () => {
    const md = await openDialog('markdown');
    expect(within(md.dialog).getByRole('heading', { name: 'Export Markdown Options' })).toBeInTheDocument();
    expect(within(md.dialog).getByText('Include taxonomy references')).toBeInTheDocument();
    expect(within(md.dialog).getByText('Include reasoning (relevance text)')).toBeInTheDocument();
  });

  it('PDF is titled "Export PDF Options"', async () => {
    const pdf = await openDialog('pdf');
    expect(within(pdf.dialog).getByRole('heading', { name: 'Export PDF Options' })).toBeInTheDocument();
  });

  it('with nothing saved both boxes start checked; Export saves them and exports with them', async () => {
    const { user, dialog, taxonomy, reasoning } = await openDialog('markdown');
    expect(taxonomy.checked).toBe(true);
    expect(reasoning.checked).toBe(true);
    expect(reasoning.disabled).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(localStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify({ includeTaxonomyRefs: true, includeReasoning: true }));
    await waitFor(() => expect(bridge.exportDebateToFile).toHaveBeenCalledWith(COMMUNITY_SESSION, 'markdown', { includeTaxonomyRefs: true, includeReasoning: true, camps: BUILTIN_AI_CONTEXT }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('unchecking taxonomy disables reasoning; the saved and exported options follow the boxes', async () => {
    const { user, dialog, taxonomy, reasoning } = await openDialog('pdf');
    await user.click(reasoning);
    expect(reasoning.checked).toBe(false);
    await user.click(taxonomy);
    expect(taxonomy.checked).toBe(false);
    expect(reasoning.disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ includeTaxonomyRefs: false, includeReasoning: false });
    await waitFor(() => expect(bridge.exportDebateToFile).toHaveBeenCalledWith(COMMUNITY_SESSION, 'pdf', { includeTaxonomyRefs: false, includeReasoning: false, camps: BUILTIN_AI_CONTEXT }));
  });

  it('saved options are loaded; a missing field defaults to true', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ includeTaxonomyRefs: false }));
    const { taxonomy, reasoning } = await openDialog('markdown');
    expect(taxonomy.checked).toBe(false);
    expect(reasoning.checked).toBe(true);
    expect(reasoning.disabled).toBe(true);
  });

  it('saved reasoning off with taxonomy missing loads as taxonomy on, reasoning off', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ includeReasoning: false }));
    const { taxonomy, reasoning } = await openDialog('markdown');
    expect(taxonomy.checked).toBe(true);
    expect(reasoning.checked).toBe(false);
  });

  it('a corrupt saved entry falls back to the defaults and records a WARN', async () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    const { taxonomy, reasoning } = await openDialog('markdown');
    expect(taxonomy.checked).toBe(true);
    expect(reasoning.checked).toBe(true);
    const recs = h.records.filter(r => r.message === 'Failed to load export options from localStorage');
    expect(recs.length).toBeGreaterThanOrEqual(1);
    expect(recs[0]).toMatchObject({ type: 'system.error', component: 'debate-tab', level: 'warn', error: { name: 'SyntaxError' } });
  });

  it('a failing save records a WARN and still exports', async () => {
    const { user, dialog } = await openDialog('markdown');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError'); });
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(h.records.filter(r => r.message === 'Failed to save export options to localStorage')).toEqual([
      expect.objectContaining({ type: 'system.error', component: 'debate-tab', level: 'warn', error: expect.objectContaining({ name: 'QuotaExceededError' }) }),
    ]);
    await waitFor(() => expect(bridge.exportDebateToFile).toHaveBeenCalledWith(COMMUNITY_SESSION, 'markdown', { includeTaxonomyRefs: true, includeReasoning: true, camps: BUILTIN_AI_CONTEXT }));
  });

  it('Cancel closes the dialog without saving or exporting', async () => {
    const { user, dialog } = await openDialog('markdown');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(bridge.exportDebateToFile).not.toHaveBeenCalled();
  });

  it('a click on the overlay cancels; a click inside the dialog does not', async () => {
    const { user, dialog } = await openDialog('markdown');
    await user.click(within(dialog).getByText('Include taxonomy references').closest('.debate-tab-export-options')!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(dialog.parentElement!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(bridge.exportDebateToFile).not.toHaveBeenCalled();
  });
});
