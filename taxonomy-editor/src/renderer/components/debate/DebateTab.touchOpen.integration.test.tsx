// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/843 (PI, prod 872cf8edb): on the phone and the iPad Air, tapping a debate in the list did not
// show it. Cause: CommunityDebateDetail's mobile auto-navigation set `location.hash`, a fragment
// navigation fires popstate, WebHistory restored /debate from it, and DEBATE_ROUTE's
// closeCommunityDebateSignal cleared the selection — the phone fell to the empty pane, the tablet
// back to the list. Mocked-store tests could not see it, so this runs the REAL DebateTab,
// LibraryListPage, debate/community/taxonomy stores, WebHistory (window.history + popstate),
// installNavSubscriber and the real routes, and taps a row at phone and tablet widths with a
// touch user agent. Design's spec (t/843#2): a stack below ~1024 px, a real route push on every
// width, no empty state, Back returns to the list with its tab and search.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  })),
});

// The real debate store loads the vocabulary through the Electron bridge in jsdom; every IPC call
// resolves empty here.
(window as unknown as { electronAPI: unknown }).electronAPI = new Proxy({}, { get: () => async () => null });

const breakpoint = vi.hoisted(() => ({ value: 'phone' as 'phone' | 'tablet' }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => breakpoint.value }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ anonymous: true }), useUserProfile: () => null }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const COMMUNITY_DEBATE = {
  id: 'cd-843', title: 'Legal personhood for fiduciary duty', created_at: '2026-11-23', updated_at: '2026-11-23',
  community_metadata: { submitted_by_display: 'Contributor-017abd68', submitted_at: '2026-11-23', approved_at: '2026-11-23', original_id: 'o-1' },
};
const OTHER_DEBATE = { ...COMMUNITY_DEBATE, id: 'cd-other', title: 'Records retention' };
const MY_DEBATE = { id: 'my-878', title: 'My own debate on audit trails', created_at: '2026-11-23', updated_at: '2026-11-23', phase: 'closed' };

vi.mock('@bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@bridge')>();
  return {
    ...actual,
    isElectronMode: () => false,
    api: {
      ...actual.api,
      getDebateQuotaStatus: vi.fn(),
      openDebateWindow: vi.fn(),
      listDebateSessions: vi.fn().mockResolvedValue([]),
      loadDebateSession: vi.fn().mockImplementation(async (id: string) => ({
        id, title: MY_DEBATE.title, created_at: '2026-11-23', updated_at: '2026-11-23', phase: 'closed',
        topic: { original: 't', refined: null, final: 't' }, source_type: 'topic', source_ref: '', source_content: '',
        active_povers: ['prometheus', 'sentinel', 'cassandra'], user_is_pover: false, transcript: [], context_summaries: [],
      })),
      loadCommunityDebateSession: vi.fn().mockImplementation(async (id: string) => ({
        id, title: id === COMMUNITY_DEBATE.id ? COMMUNITY_DEBATE.title : OTHER_DEBATE.title,
        created_at: '2026-11-23', updated_at: '2026-11-23', phase: 'closed', topic: { original: 't', refined: null, final: 't' },
        source_type: 'topic', source_ref: '', source_content: '', active_povers: ['prometheus', 'sentinel', 'cassandra'],
        user_is_pover: false, transcript: [], context_summaries: [],
      })),
    },
  };
});

// The workspace is heavy and not under test; it shows which debate the store has open.
vi.mock('../debate-workspace', async () => {
  const { useDebateStore } = await import('../../hooks/useDebateStore');
  return {
    DebateWorkspace: () => {
      const title = useDebateStore(s => s.activeDebate?.title);
      return <div data-testid="debate-workspace">{title}</div>;
    },
  };
});
vi.mock('./NewDebateDialog', async (importOriginal) => ({ ...(await importOriginal<typeof import('./NewDebateDialog')>()), NewDebateDialog: () => null }));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));
const loadDocument = vi.hoisted(() => vi.fn<(url: string) => void>());
vi.mock('../../utils/loadDocument', () => ({ loadDocument }));

import { DebateTab } from './DebateTab';
import { WebHistory } from '../../navigation/navHistory';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { installNavSubscriber } from '../../navigation/subscriber';
import { restorePath, goToPath } from '../../navigation/restore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useCommunityStore } from '../../hooks/useCommunityStore';
import { useChatStore } from '../../hooks/useChatStore';
import { useOpEdStore } from '../../hooks/useOpEdStore';
import { useInquiryStore } from '../../hooks/useInquiryStore';

import { topicWrapper } from '../../topic/testing';
// t/2778: DebateTab reads useTopic() (an export's camps), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const EMPTY_STATE = /Select a debate from the list or create a new one/;

describe.each([
  { name: 'phone (390 px, iPhone)', bp: 'phone' as const, ua: IPHONE_UA },
  { name: 'tablet (820 px, iPad Air)', bp: 'tablet' as const, ua: IPAD_UA },
])('DebateTab — tapping a Community debate on $name (t/843)', ({ bp, ua }) => {
  const originalUA = navigator.userAgent;
  let unsubscribe: () => void;
  let popstates: string[];
  const onPop = () => popstates.push(location.pathname + location.search + location.hash);

  beforeEach(() => {
    breakpoint.value = bp;
    Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
    sessionStorage.clear();
    window.history.replaceState(null, '', '/debate');
    useTaxonomyStore.setState({ activeTab: 'debate', toolbarPanel: null } as never);
    useDebateStore.setState({ activeDebateId: null, activeDebate: null, activeCommunityDebate: null, debateGenerating: false, communityReadOnly: false, sessions: [], sessionsLoading: false, loadSessions: vi.fn().mockResolvedValue(undefined) } as never);
    useCommunityStore.setState({ debates: [COMMUNITY_DEBATE, OTHER_DEBATE], loading: false, fetchDebates: vi.fn().mockResolvedValue(undefined) } as never);
    unsubscribe = installNavSubscriber(
      BUILTIN_AI_CONTEXT,
      { taxonomy: useTaxonomyStore, debate: useDebateStore, chat: useChatStore, opEd: useOpEdStore, inquiry: useInquiryStore },
      new WebHistory(),
      (path) => restorePath(BUILTIN_AI_CONTEXT, path),
    );
    popstates = [];
    window.addEventListener('popstate', onPop);
  });

  afterEach(() => {
    window.removeEventListener('popstate', onPop);
    unsubscribe();
    cleanup();
    Object.defineProperty(navigator, 'userAgent', { value: originalUA, configurable: true });
  });

  it('shows the tapped debate, pushes its route, and Back returns to the list with tab and search kept', async () => {
    const user = userEvent.setup();
    const { container } = render(<DebateTab />);

    await user.click(screen.getByRole('tab', { name: /^Community/ }));
    const search = screen.getByPlaceholderText(/^Search/) as HTMLInputElement;
    await user.type(search, 'personhood');
    // Phone renders list items, tablet the table (one layout in the DOM at a time, t/4571).
    await user.click(screen.getByText(COMMUNITY_DEBATE.title));

    // The tapped debate renders, full width, with no empty pane and no stray popstate.
    expect(await screen.findByTestId('debate-workspace')).toHaveTextContent(COMMUNITY_DEBATE.title);
    expect(document.querySelector('.community-debate-in-place')).not.toBeNull();
    expect(screen.queryByText(EMPTY_STATE)).not.toBeInTheDocument();
    expect(popstates).toEqual([]);
    // A real route, pushed (not replaced): Back has somewhere to go.
    expect(location.pathname + location.search).toBe(`/debate/${COMMUNITY_DEBATE.id}?community=1`);
    expect(location.hash).toBe('');
    // Stack: the list is not visible beside the debate.
    const list = container.querySelector('.debate-session-list') as HTMLElement;
    if (bp === 'phone') expect(container.querySelector('.two-column')).toHaveClass('has-selection');
    else expect(list.hidden).toBe(true);

    // Back.
    await act(async () => { window.history.back(); });
    await waitFor(() => expect(location.pathname + location.search).toBe('/debate'));
    await waitFor(() => expect(screen.queryByTestId('debate-workspace')).not.toBeInTheDocument());
    // The phone's detail pane stays in the DOM, hidden by CSS unless .has-selection; the tablet
    // has no second pane at all.
    if (bp === 'phone') expect(container.querySelector('.two-column')).not.toHaveClass('has-selection');
    else expect((container.querySelector('.debate-session-list') as HTMLElement).hidden).toBe(false);
    expect(screen.getByRole('tab', { name: /^Community/ })).toHaveAttribute('aria-selected', 'true');
    expect((screen.getByPlaceholderText(/^Search/) as HTMLInputElement).value).toBe('personhood');
  });

  // Quality #5673: nav.reset changes identity across the phone/tablet line; it must not re-run the
  // close-signal effect and clear an open debate when a phone is rotated after a Back round trip.
  it.runIf(bp === 'phone')('after a Back round trip, rotating to tablet with a debate open keeps it open', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<DebateTab />);
    await user.click(screen.getByRole('tab', { name: /^Community/ }));
    await user.click(screen.getByText(OTHER_DEBATE.title));
    await screen.findByTestId('debate-workspace');
    await act(async () => { window.history.back(); });
    await waitFor(() => expect(location.pathname).toBe('/debate'));
    await waitFor(() => expect(screen.queryByTestId('debate-workspace')).not.toBeInTheDocument());
    await user.click(screen.getByText(COMMUNITY_DEBATE.title));
    expect(await screen.findByTestId('debate-workspace')).toHaveTextContent(COMMUNITY_DEBATE.title);
    expect(document.querySelector('.community-debate-in-place')).not.toBeNull();

    breakpoint.value = 'tablet'; // 390 -> 844
    rerender(<DebateTab />);
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    expect(document.querySelector('.community-debate-in-place')).not.toBeNull();
    expect(location.pathname + location.search).toBe(`/debate/${COMMUNITY_DEBATE.id}?community=1`);
  });

  // t/878 (Design): rotating back to portrait must land on the open debate, not the list under
  // the debate's URL (useMobileNav's phone stack restarts at 'list' on entering phone).
  it.runIf(bp === 'phone')('portrait -> landscape -> portrait keeps the debate open, and Back still returns to the list', async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<DebateTab />);
    await user.click(screen.getByRole('tab', { name: /^Community/ }));
    await user.click(screen.getByText(COMMUNITY_DEBATE.title));
    await screen.findByTestId('debate-workspace');

    breakpoint.value = 'tablet';
    rerender(<DebateTab />);
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    breakpoint.value = 'phone';
    rerender(<DebateTab />);
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });

    expect(container.querySelector('.two-column')).toHaveClass('has-selection');
    expect(screen.getByTestId('debate-workspace')).toHaveTextContent(COMMUNITY_DEBATE.title);
    expect(document.querySelector('.community-debate-in-place')).not.toBeNull();
    expect(location.pathname + location.search).toBe(`/debate/${COMMUNITY_DEBATE.id}?community=1`);

    await act(async () => { window.history.back(); });
    await waitFor(() => expect(location.pathname + location.search).toBe('/debate'));
    await waitFor(() => expect(container.querySelector('.two-column')).not.toHaveClass('has-selection'));
    expect(screen.queryByTestId('debate-workspace')).not.toBeInTheDocument();
  });

  // t/878 (Design #5694): the phone stack follows an open item, so every way back to the list must
  // also close the item, or the reader is pushed straight back in. The header ← is either Back
  // (navHistory.back → popstate → DEBATE_ROUTE) or, with no history on phone, Up (goToPath(BUILTIN_AI_CONTEXT, '/debate')
  // → DEBATE_ROUTE.restore). Both are exercised here, for a Community and a My debate.
  describe.runIf(bp === 'phone')('every way back to the list stays on the list (no push back in)', () => {
    const openCommunity = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('tab', { name: /^Community/ }));
      await user.click(screen.getByText(COMMUNITY_DEBATE.title));
      expect(await screen.findByTestId('debate-workspace')).toHaveTextContent(COMMUNITY_DEBATE.title);
    };
    const openMy = async (user: ReturnType<typeof userEvent.setup>) => {
      useDebateStore.setState({ sessions: [MY_DEBATE] } as never);
      await user.click(screen.getByRole('tab', { name: /^My/ }));
      await user.click(screen.getByText(MY_DEBATE.title));
      expect(await screen.findByTestId('debate-workspace')).toHaveTextContent(MY_DEBATE.title);
    };
    const back = async () => { await act(async () => { window.history.back(); }); };
    const up = async () => { await act(async () => { goToPath(BUILTIN_AI_CONTEXT, '/debate'); }); };

    it.each([
      { item: 'Community', open: openCommunity, how: 'Back', go: back },
      { item: 'Community', open: openCommunity, how: 'Up', go: up },
      { item: 'My', open: openMy, how: 'Back', go: back },
      { item: 'My', open: openMy, how: 'Up', go: up },
    ])('$item debate, header ← as $how', async ({ open, go }) => {
      const user = userEvent.setup();
      const { container } = render(<DebateTab />);
      await open(user);
      expect(container.querySelector('.two-column')).toHaveClass('has-selection');

      await go();
      await waitFor(() => expect(location.pathname + location.search).toBe('/debate'));
      await waitFor(() => expect(container.querySelector('.two-column')).not.toHaveClass('has-selection'));
      // Give any follow-up effect a chance to push back in, then check it didn't.
      await act(async () => { await new Promise(r => setTimeout(r, 100)); });
      expect(container.querySelector('.two-column')).not.toHaveClass('has-selection');
      expect(screen.queryByTestId('debate-workspace')).not.toBeInTheDocument();
      expect(location.pathname + location.search).toBe('/debate');
    });
  });

  // t/878: the same from a landscape (tablet-width) start: opened there, then rotated to portrait.
  it.runIf(bp === 'tablet')('opened in landscape, rotating to portrait shows the debate, not the list', async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<DebateTab />);
    await user.click(screen.getByRole('tab', { name: /^Community/ }));
    await user.click(screen.getByText(COMMUNITY_DEBATE.title));
    await screen.findByTestId('debate-workspace');

    breakpoint.value = 'phone';
    rerender(<DebateTab />);
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });

    expect(container.querySelector('.two-column')).toHaveClass('has-selection');
    expect(screen.getByTestId('debate-workspace')).toHaveTextContent(COMMUNITY_DEBATE.title);
    expect(document.querySelector('.community-debate-in-place')).not.toBeNull();
  });

  // While the reader's own debate runs, a community debate isn't loaded in place; its "open in a new
  // window now" button on a touch UA loads the popout as a full document, never by a hash write
  // (a hash write fires popstate and the router closes the debate: the t/843 bug).
  it('the busy-state "Open in a new window now" button never writes the hash', async () => {
    useDebateStore.setState({ debateGenerating: true, communityReadOnly: false } as never);
    const user = userEvent.setup();
    render(<DebateTab />);
    await user.click(screen.getByRole('tab', { name: /^Community/ }));
    await user.click(screen.getByText(COMMUNITY_DEBATE.title));
    const button = await screen.findByRole('button', { name: 'Open in a new window now' });
    loadDocument.mockClear();
    await user.click(button);
    // Quality's #5673 follow-up: pin the positive behaviour, so a no-op button fails.
    expect(loadDocument).toHaveBeenCalledTimes(1);
    expect(loadDocument).toHaveBeenCalledWith(`${location.origin}/#debate-window?id=${encodeURIComponent(COMMUNITY_DEBATE.id)}&source=community`);
    expect(location.hash).toBe('');
    expect(popstates).toEqual([]);
    expect(location.pathname + location.search).toBe(`/debate/${COMMUNITY_DEBATE.id}?community=1`);
  });
});
