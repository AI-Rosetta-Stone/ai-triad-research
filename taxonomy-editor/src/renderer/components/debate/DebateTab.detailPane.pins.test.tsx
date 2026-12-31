// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2568 (tests only): pins for DebateDetailPane.tsx as it is on main: the right pane's choice per toolbar panel (resize handle,
// search / prompts / lineage / any other panel, the detail pane); the detail pane's community / phone / desktop / empty views and
// the example bar's "ask" going to the inquiry tab; the desktop summary (header, phase badge, POVers, Open in Window and its
// failure record, Calibration, Share and its three failure messages, export status, topic, simple view); and the statistics,
// source and configuration sections. Children are stubs; the flight recorder is captured.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { DRAFT_NOT_SHARED } from '../../lib/draftShare';
import { ALREADY_COMMUNITY_MESSAGE } from '../../lib/isCommunityDebate';

const h = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  fullWidth: false,
  setActiveTab: vi.fn(),
  anonymous: false,
  adminFlag: false,
  electron: false,
  viewMode: 'full' as string,
  openDebateWindow: vi.fn(),
  submitToCommunity: vi.fn(),
}));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign((select: (s: { policyRegistry: null }) => unknown) => select({ policyRegistry: null }), { getState: () => ({ setActiveTab: h.setActiveTab }) }),
}));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: h.anonymous }) }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => h.adminFlag }));
vi.mock('../../store/preferencesStore', () => ({ usePreferencesStore: (sel: (s: { viewMode: string }) => unknown) => sel({ viewMode: h.viewMode }) }));
vi.mock('@bridge', () => ({ api: { openDebateWindow: h.openDebateWindow, submitToCommunity: h.submitToCommunity }, isElectronMode: () => h.electron }));
// t/3055: the submit dialog is answered at once (not ticked); the dialog has its own tests.
vi.mock('../shared/debateSubmit', async orig => ({ ...await orig<object>(), askDebateSubmit: async () => ({}), hasDebateDiagnostics: () => false }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({ isFullWidthPanel: () => h.fullWidth }));
vi.mock('../edge-browser/SearchPreview', () => ({ SearchPreview: ({ onClear }: { onClear: () => void }) => <button type="button" data-testid="search-preview" onClick={onClear}>clear</button> }));
vi.mock('../chat/PromptsPanel', () => ({ PromptDetailPanel: () => <div data-testid="prompt-detail" /> }));
vi.mock('../shared/LineageDetailView', () => ({ LineageDetailView: ({ value }: { value: string | null }) => <div data-testid="lineage">{value}</div> }));
vi.mock('../analysis/ParameterHistoryPanel', () => ({ ParameterHistoryPanel: () => <div data-testid="calibration-panel" /> }));
// t/3929: these panes show a slot for the one kept workspace.
vi.mock('./KeptWorkspace', () => ({ WorkspaceSlot: () => <div data-testid="workspace" /> }));
vi.mock('./ExportDropdown', () => ({ ExportDropdown: () => <div data-testid="export-dropdown" /> }));
vi.mock('./DebateBriefExports', () => ({ useDebateBriefExports: () => ({ openBrief: vi.fn(), node: <div data-testid="brief-node" /> }) }));
vi.mock('./HomeExampleBar', () => ({ HomeExampleBar: ({ onAsk }: { onAsk: () => void }) => <button type="button" data-testid="example-bar" onClick={onAsk}>ask</button> }));
vi.mock('./CommunityDebateDetail', () => ({ CommunityDebateDetail: ({ debate }: { debate: { id: string } }) => <div data-testid="community-detail">{debate.id}</div> }));

import { DebateRightPane, DebateConfigSection } from './DebateDetailPane';
import type { DebateRightPaneProps } from './DebateDetailPane';
import type { DebateSession } from '../../types/debate';
import { topicWrapper } from '../../topic/testing';

function makeDebate(o: Record<string, unknown> = {}): DebateSession {
  return {
    id: 'deb-123', title: 'A debate', phase: 'closed', active_povers: ['accelerationist'],
    topic: { original: 'Original topic', refined: null, final: null },
    created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-02T10:00:00Z',
    source_type: 'topic', source_ref: '', transcript: [],
    ...o,
  } as unknown as DebateSession;
}

function pane(o: Partial<DebateRightPaneProps> = {}) {
  const props: DebateRightPaneProps = {
    toolbarPanel: null, promptInspectorActive: false, onMouseDown: vi.fn() as never, onTouchStart: vi.fn() as never,
    searchPreviewId: null, setSearchPreviewId: vi.fn(), selectedPromptEntry: null, lineagePreviewValue: 'lv',
    setLineagePreviewValue: vi.fn(), isPhone: false, activeDebate: null, selectedCommunityDebate: null, lastOpenedVariant: 'my',
    nav: {} as never, handleExport: vi.fn(), exportStatus: null, handleNewDebate: vi.fn() as never, handleDebateTopic: vi.fn(),
    ...o,
  };
  return { ...render(<DebateRightPane {...props} />, { wrapper: topicWrapper() }), props };
}

const summary = (debate: DebateSession, o: Partial<DebateRightPaneProps> = {}) => pane({ activeDebate: debate, ...o });

beforeEach(() => {
  h.records.length = 0;
  h.fullWidth = false;
  h.setActiveTab.mockReset();
  h.anonymous = false;
  h.adminFlag = false;
  h.electron = false;
  h.viewMode = 'full';
  h.openDebateWindow.mockReset().mockResolvedValue(undefined);
  h.submitToCommunity.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('DebateRightPane: per toolbar panel (t/2568 pins)', () => {
  it('a full-width panel renders nothing', () => {
    h.fullWidth = true;
    const { container } = pane({ toolbarPanel: 'search' });
    expect(container.childElementCount).toBe(0);
  });

  it('search: a resize handle wired to both handlers, and the search preview whose clear empties the selection', () => {
    const { container, props } = pane({ toolbarPanel: 'search' });
    const handle = container.firstElementChild as HTMLElement;
    expect(handle.className).toBe('resize-handle');
    fireEvent.mouseDown(handle);
    fireEvent.touchStart(handle);
    expect(props.onMouseDown).toHaveBeenCalledTimes(1);
    expect(props.onTouchStart).toHaveBeenCalledTimes(1);
    expect((handle.nextElementSibling as HTMLElement).className).toBe('detail-panel');
    fireEvent.click(screen.getByTestId('search-preview'));
    expect(props.setSearchPreviewId).toHaveBeenCalledWith(null);
  });

  it('prompts without the inspector: the prompt detail; with it: the generic hint', () => {
    const a = pane({ toolbarPanel: 'prompts' });
    expect(screen.getByTestId('prompt-detail')).toBeInTheDocument();
    expect(a.container.firstElementChild!.className).toBe('resize-handle');
    a.unmount();
    pane({ toolbarPanel: 'prompts', promptInspectorActive: true });
    expect(screen.queryByTestId('prompt-detail')).toBeNull();
    expect(screen.getByText('Select an item in the prompts panel').className).toBe('detail-panel-empty');
  });

  it('lineage: the lineage view with the preview value', () => {
    const { container } = pane({ toolbarPanel: 'lineage' });
    expect(screen.getByTestId('lineage').textContent).toBe('lv');
    expect(container.firstElementChild!.className).toBe('resize-handle');
  });

  it('another panel: a handle and "Select an item in the <panel> panel"', () => {
    const { container } = pane({ toolbarPanel: 'edges' });
    expect(container.firstElementChild!.className).toBe('resize-handle');
    expect(screen.getByText('Select an item in the edges panel')).toBeInTheDocument();
  });

  it('no panel: the detail pane behind a resize handle', () => {
    const { container, props } = pane();
    const handle = container.firstElementChild as HTMLElement;
    expect(handle.className).toBe('resize-handle');
    fireEvent.mouseDown(handle);
    expect(props.onMouseDown).toHaveBeenCalledTimes(1);
    expect((handle.nextElementSibling as HTMLElement).className).toBe('detail-panel');
  });
});

describe('DebateDetailPane: which view (t/2568 pins)', () => {
  it('a community debate opened from Community: the example bar (ask -> inquiry) and the community detail', () => {
    pane({ lastOpenedVariant: 'community', selectedCommunityDebate: { id: 'cd-1' } as never, activeDebate: makeDebate() });
    expect(screen.getByTestId('community-detail').textContent).toBe('cd-1');
    fireEvent.click(screen.getByTestId('example-bar'));
    expect(h.setActiveTab).toHaveBeenCalledWith('inquiry');
  });

  it('a selected community debate but My last opened: the active debate instead', () => {
    pane({ lastOpenedVariant: 'my', selectedCommunityDebate: { id: 'cd-1' } as never, activeDebate: makeDebate() });
    expect(screen.queryByTestId('community-detail')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open in Window' })).toBeInTheDocument();
  });

  it('on a phone: the example bar (ask -> inquiry) and the workspace', () => {
    pane({ isPhone: true, activeDebate: makeDebate() });
    expect(screen.getByTestId('workspace')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open in Window' })).toBeNull();
    fireEvent.click(screen.getByTestId('example-bar'));
    expect(h.setActiveTab).toHaveBeenCalledWith('inquiry');
  });

  it('on desktop: the example bar (ask -> inquiry) and the summary', () => {
    pane({ activeDebate: makeDebate() });
    expect(screen.queryByTestId('workspace')).toBeNull();
    fireEvent.click(screen.getByTestId('example-bar'));
    expect(h.setActiveTab).toHaveBeenCalledWith('inquiry');
  });

  it('nothing open: the empty state with "+ New Debate"', () => {
    const { props, container } = pane();
    const empty = container.querySelector('.debate-empty-state')!;
    expect(empty.querySelector('h2')!.textContent).toBe('Perspective Debater');
    expect(empty.querySelector('p')!.textContent).toBe('Select a debate from the list or create a new one.');
    const button = screen.getByRole('button', { name: '+ New Debate' });
    expect(button.className).toBe('btn');
    fireEvent.click(button);
    expect(props.handleNewDebate).toHaveBeenCalledTimes(1);
  });

  it('nothing open, anonymous: no "+ New Debate"', () => {
    h.anonymous = true;
    pane();
    expect(screen.queryByRole('button', { name: '+ New Debate' })).toBeNull();
  });
});

describe('DebateDetailSummary: header, actions and topic (t/2568 pins)', () => {
  it('the title, id and phase badge', () => {
    const { container } = summary(makeDebate());
    const root = container.querySelector('.debate-detail-summary')!;
    const header = root.firstElementChild as HTMLElement;
    expect(header.className).toBe('debate-detail-header');
    expect(header.querySelector('h2.debate-detail-title')!.textContent).toBe('A debate');
    expect(header.querySelector('.debate-tab-detail-id')!.textContent).toBe('deb-123');
    const badge = header.querySelector('.debate-phase-badge')!;
    expect(badge.className).toBe('debate-phase-badge phase-closed');
    expect(badge.textContent!.trim()).toBe('Closed');
  });

  it('an unknown phase shows as given', () => {
    const { container } = summary(makeDebate({ phase: 'weird' }));
    expect(container.querySelector('.debate-phase-badge')!.textContent!.trim()).toBe('weird');
  });

  it('the POVers: a known one by its label and colour, an unknown one by its id in the muted colour', () => {
    const { container } = summary(makeDebate({ active_povers: ['user', 'mystery'] }));
    const chips = Array.from(container.querySelectorAll('.debate-detail-povers > .debate-detail-pover')) as HTMLElement[];
    expect(chips.map(c => c.textContent!.trim())).toEqual(['You', 'mystery']);
    expect(chips[0].style.borderColor).toBe('var(--color-user)');
    expect(chips[1].style.borderColor).toBe('var(--text-muted)');
  });

  it('Open in Window opens the popout; a failure is recorded as a WARN (name "Error" when it has none)', async () => {
    h.openDebateWindow.mockRejectedValue({ toString: () => 'no window' });
    summary(makeDebate());
    const button = screen.getByRole('button', { name: 'Open in Window' });
    expect(button.className).toBe('btn btn-primary');
    fireEvent.click(button);
    expect(h.openDebateWindow).toHaveBeenCalledWith('deb-123');
    await waitFor(() => expect(h.records).toEqual([{
      type: 'system.error', component: 'debate-tab', level: 'warn',
      message: 'Failed to open debate popout window — debate stays inline',
      error: { name: 'Error', message: 'no window', stack: undefined },
    }]));
  });

  it('Calibration: hidden by default; shown for an admin, toggling the panel; hidden in the simple view', () => {
    const a = summary(makeDebate());
    expect(screen.queryByRole('button', { name: 'Calibration' })).toBeNull();
    a.unmount();
    h.adminFlag = true;
    const b = summary(makeDebate());
    fireEvent.click(screen.getByRole('button', { name: 'Calibration' }));
    expect(screen.getByTestId('calibration-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Calibration' }));
    expect(screen.queryByTestId('calibration-panel')).toBeNull();
    b.unmount();
    h.viewMode = 'simple';
    summary(makeDebate());
    expect(screen.queryByRole('button', { name: 'Calibration' })).toBeNull();
  });

  it('Calibration shows on desktop (Electron) without the admin flag', () => {
    h.electron = true;
    summary(makeDebate());
    expect(screen.getByRole('button', { name: 'Calibration' })).toBeInTheDocument();
  });

  it('the export status shows when set', () => {
    const { container } = summary(makeDebate(), { exportStatus: 'Exported!' });
    expect(container.querySelector('.debate-detail-export-status')!.textContent).toBe('Exported!');
  });

  it('the topic: final over refined over original; "Original:" only when refined differs', () => {
    const a = summary(makeDebate({ topic: { original: 'O', refined: 'R', final: 'F' } }));
    expect(a.container.querySelector('.debate-detail-topic')!.textContent).toBe('F');
    expect(a.container.querySelector('.debate-detail-topic-original')!.textContent).toBe('Original: O');
    a.unmount();
    const b = summary(makeDebate({ topic: { original: 'O', refined: 'R', final: null } }));
    expect(b.container.querySelector('.debate-detail-topic')!.textContent).toBe('R');
    b.unmount();
    const c = summary(makeDebate({ topic: { original: 'O', refined: 'O', final: null } }));
    expect(c.container.querySelector('.debate-detail-topic')!.textContent).toBe('O');
    expect(c.container.querySelector('.debate-detail-topic-original')).toBeNull();
  });

  it('the simple view hides statistics, timestamps, source and configuration', () => {
    h.viewMode = 'simple';
    const { container } = summary(makeDebate({ audience: 'policymakers' }));
    expect(container.querySelector('.debate-detail-grid')!.childElementCount).toBe(0);
  });

  it('the full view shows the timestamps', () => {
    const { container } = summary(makeDebate());
    const labels = Array.from(container.querySelectorAll('.debate-detail-grid .debate-detail-meta-row > .debate-detail-label')).map(e => e.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Created:', 'Updated:']));
  });
});

describe('DebateDetailSummary: Share to Community (t/2568 pins)', () => {
  it('a community debate has no Share button', () => {
    summary(makeDebate({ community_metadata: { submitted_at: 'x' } }));
    expect(screen.queryByRole('button', { name: 'Share to Community' })).toBeNull();
  });

  it('success: "Submitting..." then "Shared! (<first 8 of the id>)", cleared after 4 s', async () => {
    vi.useFakeTimers();
    let resolve!: (v: { submissionId: string }) => void;
    h.submitToCommunity.mockReturnValue(new Promise(r => { resolve = r; }));
    summary(makeDebate());
    fireEvent.click(screen.getByRole('button', { name: 'Share to Community' }));
    await act(async () => {}); // t/3055: the dialog answers first
    expect(screen.getByRole('button', { name: 'Submitting...' })).toBeDisabled();
    expect(h.submitToCommunity).toHaveBeenCalledWith('debate', expect.objectContaining({ id: 'deb-123' }), undefined, {});
    await act(async () => { resolve({ submissionId: 'abcdefghijk' }); });
    expect(screen.getByRole('button', { name: 'Shared! (abcdefgh)' })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(3999); });
    expect(screen.getByRole('button', { name: 'Shared! (abcdefgh)' })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole('button', { name: 'Share to Community' })).not.toBeDisabled();
  });

  it.each([
    ['an Error', new Error('server down'), 'Failed: server down', 'Error'],
    ['an already-shared refusal', new Error('already_published'), `Failed: ${ALREADY_COMMUNITY_MESSAGE}`, 'Error'],
    ['a non-Error', 'plain refusal', 'Failed: plain refusal', 'Error'],
  ] as const)('failure with %s: recorded, the message shown, cleared after 4 s', async (_n, err, shown, name) => {
    vi.useFakeTimers();
    h.submitToCommunity.mockRejectedValue(err);
    summary(makeDebate());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share to Community' })); });
    expect(screen.getByRole('button', { name: shown })).toBeInTheDocument();
    expect(h.records).toEqual([expect.objectContaining({
      type: 'system.error', component: 'debate-detail-summary', level: 'error', message: 'Failed to share debate to community',
      error: expect.objectContaining({ name, message: String(err) }),
    })]);
    act(() => { vi.advanceTimersByTime(4000); });
    expect(screen.getByRole('button', { name: 'Share to Community' })).toBeInTheDocument();
  });
});

describe('DebateStatsSection (t/2568 pins)', () => {
  const stats = (container: HTMLElement) => Array.from(container.querySelectorAll('.debate-detail-stats > .debate-detail-stat')).map(s => [
    s.querySelector('.debate-detail-stat-value')!.textContent, s.querySelector('.debate-detail-stat-label')!.textContent,
  ]);

  it('turns count statements and openings only; arguments, relations and evaluations show when non-zero', () => {
    const { container } = summary(makeDebate({
      transcript: [{ type: 'statement' }, { type: 'opening' }, { type: 'system' }],
      argument_network: { nodes: [1, 2, 3], edges: [1] },
      neutral_evaluations: [1, 2],
    }));
    expect(container.querySelector('.debate-detail-grid > .debate-detail-section > h3')!.textContent).toBe('Statistics');
    expect(stats(container)).toEqual([['2', 'Turns'], ['3', 'Arguments'], ['1', 'Relations'], ['2', 'Evaluations']]);
  });

  it('with no transcript, network or evaluations: only "0 Turns"', () => {
    const { container } = summary(makeDebate({ transcript: undefined, neutral_evaluations: [] }));
    expect(stats(container)).toEqual([['0', 'Turns']]);
  });
});

describe('DebateSourceSection (t/2568 pins)', () => {
  const rows = (container: HTMLElement) => {
    const section = Array.from(container.querySelectorAll('.debate-detail-section')).find(s => s.querySelector('h3')!.textContent === 'Source')!;
    return Array.from(section.querySelectorAll('.debate-detail-meta-row')).map(r => r.textContent);
  };

  it('a document shows its label and the file name of the reference, titled with the full path', () => {
    const { container } = summary(makeDebate({ source_type: 'document', source_ref: 'sources/abc/doc.md' }));
    expect(rows(container)).toEqual(['Type:Document', 'Reference:doc.md']);
    expect(container.querySelector('.debate-detail-source-ref')!.getAttribute('title')).toBe('sources/abc/doc.md');
  });

  it('a URL shows the whole reference; an unknown type shows as given; no reference, no row', () => {
    const a = summary(makeDebate({ source_type: 'url', source_ref: 'https://x.test/a/b' }));
    expect(rows(a.container)).toEqual(['Type:Web URL', 'Reference:https://x.test/a/b']);
    a.unmount();
    const b = summary(makeDebate({ source_type: 'odd', source_ref: '' }));
    expect(rows(b.container)).toEqual(['Type:odd']);
  });
});

describe('DebateConfigSection (t/2568 pins)', () => {
  const rows = (container: HTMLElement) => Array.from(container.querySelectorAll('.debate-detail-meta-row')).map(r => r.textContent);

  it('nothing to show without audience, model, protocol or origin', () => {
    const { container } = render(<DebateConfigSection debate={makeDebate()} />, { wrapper: topicWrapper() });
    expect(container.childElementCount).toBe(0);
  });

  it.each([
    ['audience', { audience: 'policy_makers' }],
    ['model', { debate_model: 'm' }],
    ['protocol', { protocol_id: 'p' }],
    ['origin', { origin: { mode: 'cli' } }],
  ] as const)('any one of them (%s) shows the section', (_n, o) => {
    const { container } = render(<DebateConfigSection debate={makeDebate(o)} />, { wrapper: topicWrapper() });
    const section = container.firstElementChild!;
    expect(section.className).toBe('debate-detail-section');
    expect(section.querySelector('h3')!.textContent).toBe('Configuration');
  });

  it('every row, in order, with the speaker-model table', () => {
    const { container } = render(<DebateConfigSection debate={makeDebate({
      origin: { mode: 'gui', command: 'run it' }, audience: 'policy_makers', debate_model: 'model-x', protocol_id: 'proto-1',
      model_tier: 'tier-2', exclude_greatest_hits: true, speaker_models: { prometheus: 'm1', sentinel: 'm2' },
    })} />, { wrapper: topicWrapper() });
    expect(rows(container)).toEqual([
      'Created via:GUI (Electron app)', 'Command:run it', 'Audience:policy makers', 'Model:model-x', 'Protocol:proto-1',
      'Model Tier:tier-2', 'Well-tested exclusion:On',
    ]);
    expect(container.querySelector('.debate-tab-command-row > code.debate-tab-command-code')!.textContent).toBe('run it');
    expect(Array.from(container.querySelectorAll('.debate-detail-meta-row > .debate-detail-label')).length).toBe(7);
    const table = container.querySelector('.debate-tab-speaker-models > table.debate-tab-speaker-table')!;
    expect(container.querySelector('.debate-tab-speaker-models > .debate-detail-label.debate-tab-speaker-models-label')!.textContent).toBe('Speaker Models:');
    expect(Array.from(table.querySelectorAll('thead > tr.debate-tab-speaker-thead-row > th.debate-tab-speaker-th')).map(t => t.textContent)).toEqual(['Speaker', 'Model']);
    expect(Array.from(table.querySelectorAll('tbody > tr.debate-tab-speaker-tbody-row')).map(r => [
      r.querySelector('td.debate-tab-speaker-td')!.textContent, r.querySelector('td.debate-tab-speaker-td-model')!.textContent,
    ])).toEqual([['prometheus', 'm1'], ['sentinel', 'm2']]);
  });

  it.each([
    ['cli', 'CLI (headless runner)'],
    ['inquiry', 'Ask a Question'],
    ['other-mode', 'other-mode'],
  ])('origin mode %s reads "%s"', (mode, label) => {
    const { container } = render(<DebateConfigSection debate={makeDebate({ origin: { mode } })} />, { wrapper: topicWrapper() });
    expect(rows(container)[0]).toBe(`Created via:${label}`);
  });

  it('exclusion Off; hidden for a copy; no speaker table when empty', () => {
    const a = render(<DebateConfigSection debate={makeDebate({ audience: 'a', speaker_models: {} })} />, { wrapper: topicWrapper() });
    expect(rows(a.container)).toEqual(['Audience:a', 'Well-tested exclusion:Off']);
    expect(a.container.querySelector('.debate-tab-speaker-models')).toBeNull();
    a.unmount();
    const b = render(<DebateConfigSection debate={makeDebate({ audience: 'a', copied_from_community: 'c-1' })} />, { wrapper: topicWrapper() });
    expect(rows(b.container)).toEqual(['Audience:a']);
  });
});

describe('the desktop summary of a Test my draft debate (t/3811)', () => {
  it('has Share off with the reason shown, and sends nothing', () => {
    summary(makeDebate({ use: 'test_draft' }));
    const button = screen.getByRole('button', { name: 'Share to Community' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(screen.getByText(DRAFT_NOT_SHARED)).toBeInTheDocument();
    expect(h.submitToCommunity).not.toHaveBeenCalled();
  });
});

