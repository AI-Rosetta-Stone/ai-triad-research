// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581 (RefactorerComplex mutation gate on App.tsx, packets app-1 and app-2): what the existing App.*.test files do not reach.
// The window routes behind a feature flag, the bridge-error record, the hashchange listener's removal, the UpdatePrompt being web-only,
// the file viewer's loading and error records, the toolbar-pane fallback set, and MainApp's own markup, tab slots and flag gates
// (rendered through App, with every child component a sentinel).

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({
  record: vi.fn(),
  loaders: [] as Array<() => unknown>,
  flags: {} as Record<string, boolean>,
  getCliFileArg: vi.fn(),
  focusNodeRequests: vi.fn(),
  store: {
    activeTab: 'rosetta-stone', loading: false, backgroundLoading: false, loadingProgress: { completed: [] as unknown[], total: 0 },
    loadAll: () => undefined, colorScheme: 'light', paneSpacing: 'normal', zoomLevel: 1, zoomIn: () => undefined, zoomOut: () => undefined,
    zoomReset: () => undefined, toolbarPanel: null as string | null,
  },
  opedsFlag: false,
  breakpoint: 'desktop',
}));

vi.mock('@bridge', () => ({
  api: { getCliFileArg: h.getCliFileArg },
  isElectronMode: () => false,
  emitBriefTimeout: vi.fn(),
  emitBriefRetriesExhausted: vi.fn(),
  setActiveDebateId: vi.fn(),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('./lib/clientConfig', () => ({ initClientConfig: vi.fn() }));
vi.mock('./lib/flightRecorderInit', () => ({ initFlightRecorder: vi.fn() }));
vi.mock('./lib/swEventListener', () => ({ initSwEventListener: vi.fn() }));
vi.mock('./lib/initAnalyticsSession', () => ({ initAnalyticsSession: vi.fn() }));
vi.mock('./hooks/useFeatureFlags', () => ({
  useFeatureFlagStore: { getState: () => ({ refresh: vi.fn() }) },
  useFlag: (name: string) => h.flags[name] ?? false,
}));
vi.mock('./hooks/useTheoryLinkHotkey', () => ({ useTheoryLinkHotkey: vi.fn() }));
vi.mock('./utils/recordingLazy', async () => {
  const { lazy } = await import('react');
  return { recordingLazy: (loader: () => Promise<{ default: React.ComponentType }>) => { h.loaders.push(loader); return lazy(loader); } };
});

// Hooks MainApp calls
vi.mock('./hooks/useTaxonomyStore', () => ({ useTaxonomyStore: () => h.store }));
vi.mock('./hooks/useAppZoom', () => ({ useAppZoom: vi.fn() }));
vi.mock('./routing/useAppRoute', () => ({ useAppRoute: vi.fn() }));
vi.mock('./hooks/useNavigationShortcuts', () => ({ useNavigationShortcuts: vi.fn() }));
vi.mock('./hooks/useBreakpoint', () => ({ useBreakpoint: () => h.breakpoint }));
vi.mock('./hooks/useIsTouchDevice', () => ({ useIsTouchDevice: () => false }));
vi.mock('./hooks/usePrecache', () => ({ usePrecache: () => ({ progress: null, cancel: vi.fn(), dismiss: vi.fn() }) }));
vi.mock('./app/useAppEffects', () => ({
  useOpedsFlag: () => h.opedsFlag,
  useReloadTaxonomyRequests: vi.fn(),
  useFocusNodeRequests: () => h.focusNodeRequests(),
  useThemeEffect: vi.fn(),
  usePaneSpacingAttr: vi.fn(),
  useBreakpointAttr: vi.fn(),
  useTouchAttr: vi.fn(),
  useScreenshotHotkey: vi.fn(),
}));
vi.mock('./app/useFirstRun', () => ({ useFirstRun: () => ({ showFirstRun: false }) }));
vi.mock('./app/useDataUpdates', () => ({ useDataUpdates: () => ({ dataUpdate: null }) }));
vi.mock('./app/MainAppParts', () => ({
  FirstRunGate: () => <div data-testid="first-run-gate" />,
  LoadingScreen: () => <div data-testid="loading-screen" />,
  BackgroundLoadingBanner: () => <div data-testid="background-banner" />,
  DataUpdateBanner: () => null,
}));

// Components MainApp renders: sentinels (or nothing)
vi.mock('./components/home/HideOnHome', () => ({ HideOnHome: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('./components/navigation/LocationBarHost', () => ({ LocationBarHost: () => null }));
vi.mock('./components/shared/Toolbar', () => ({ Toolbar: () => <div data-testid="toolbar" /> }));
vi.mock('./components/shared/TabBar', () => ({ TabBar: () => <div data-testid="tab-bar" /> }));
vi.mock('./components/sync/SaveBar', () => ({ SaveBar: () => null }));
vi.mock('./components/sync/SaveConflictBanner', () => ({ SaveConflictBanner: () => null }));
vi.mock('./components/PolicyRecountNotice', () => ({ PolicyRecountNotice: () => null }));
vi.mock('./topic/TopicProvider', async () => {
  const { BUILTIN_AI_CONTEXT } = await import('@lib/topic/browser');
  return { useTopic: () => BUILTIN_AI_CONTEXT }; // t/2713: EagerTabs reads the topic's camps
});
vi.mock('./components/taxonomy/PovTab', () => ({ PovTab: ({ pov }: { pov: string }) => <div data-testid={`pov-${pov}`} /> }));
vi.mock('./components/settings/WhatsNewToast', () => ({ WhatsNewToast: () => null }));
vi.mock('./components/settings/HelpDialog', () => ({ HelpDialog: () => null }));
vi.mock('./components/perspectiveProfile/PerspectiveProfileHost', () => ({ PerspectiveProfileHost: () => null }));
vi.mock('./components/RosettaStoneTab', () => ({ RosettaStoneTab: () => <div data-testid="tab-rosetta-stone" /> }));
vi.mock('./components/shared/BottomNav', () => ({ BottomNav: () => null }));
vi.mock('./components/shared/HamburgerMenu', () => ({ HamburgerMenu: () => null }));
vi.mock('./components/sync/GitProgressBanner', () => ({ GitProgressBanner: () => null }));
vi.mock('./components/community/AnonymousBanner', () => ({ AnonymousBanner: () => null }));
vi.mock('./components/shared/ResilienceBanner', () => ({ ResilienceBanner: () => null }));
vi.mock('./components/shared/QuotaBanner', () => ({ QuotaBanner: () => null }));
vi.mock('./components/shared/EmbeddingsStaleBanner', () => ({ EmbeddingsStaleBanner: () => null }));
vi.mock('./components/shared/OrphanedTagsBanner', () => ({ OrphanedTagsBanner: () => null }));
vi.mock('./components/shared/RetiredModelBanner', () => ({ RetiredModelBanner: () => null }));
vi.mock('./components/shared/FreeTierDisclosure', () => ({ FreeTierDisclosure: () => null }));
vi.mock('./components/shared/PrecacheToast', () => ({ PrecacheToast: () => null }));
vi.mock('./components/navigation/RunToastHost', () => ({ RunToastHost: () => null }));
vi.mock('./components/shared/DiagnosticsDrawer', () => ({ DiagnosticsDrawer: () => null }));
vi.mock('./components/shared/GlobalDetailPaneHost', () => ({ GlobalDetailPaneHost: () => null }));
vi.mock('./components/shared/ToolbarPaneRenderer', () => ({
  ToolbarPaneRenderer: ({ panel }: { panel: string }) => <div data-testid={`toolbar-pane-${panel}`} />,
  PhoneToolClose: () => null,
}));

// Lazy tabs and routed windows: one sentinel each
vi.mock('./components/debate/SituationsTab', () => ({ SituationsTab: () => <div data-testid="tab-situations" /> }));
vi.mock('./components/conflict/ConflictsTab', () => ({ ConflictsTab: () => <div data-testid="tab-conflicts" /> }));
vi.mock('./components/debate/DebateTab', () => ({ DebateTab: () => <div data-testid="tab-debate" /> }));
vi.mock('./components/chat/ChatTab', () => ({ ChatTab: () => <div data-testid="tab-chat" /> }));
vi.mock('./components/opeds/OpEdTab', () => ({ OpEdTab: () => <div data-testid="tab-opeds" /> }));
vi.mock('./components/analysis/SummariesTab', () => ({ SummariesTab: () => <div data-testid="tab-summaries" /> }));
vi.mock('./components/debate/CruxesTab', () => ({ CruxesTab: () => <div data-testid="tab-cruxes" /> }));
vi.mock('./components/taxonomy/ValidationTab', () => ({ ValidationTab: () => <div data-testid="tab-validation" /> }));
vi.mock('./components/organizations/OrganizationsTab', () => ({ OrganizationsTab: () => <div data-testid="tab-organizations" /> }));
vi.mock('./components/inquiry/InquiryTab', () => ({ InquiryTab: () => <div data-testid="tab-inquiry" /> }));
vi.mock('./components/analysis/AnalyticsDashboard', () => ({ AnalyticsDashboard: () => <div data-testid="route-analytics" /> }));
vi.mock('./components/analysis/EngagementDashboard', () => ({ EngagementDashboard: () => <div data-testid="route-engagement" /> }));

const { App, tabsWithOwnToolbarPane, tabNeedsToolbarFallback } = await import('./App');

const originalHash = window.location.hash;
const setStore = (over: Partial<typeof h.store>) => { Object.assign(h.store, over); };

beforeEach(() => {
  (window as unknown as { electronAPI?: unknown }).electronAPI = {};
  h.getCliFileArg.mockReset().mockResolvedValue(null);
  h.record.mockClear();
  h.focusNodeRequests.mockClear();
  h.flags = {};
  h.opedsFlag = false;
  h.breakpoint = 'desktop';
  Object.assign(h.store, { activeTab: 'rosetta-stone', loading: false, backgroundLoading: false, toolbarPanel: null, loadingProgress: { completed: [], total: 0 } });
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.location.hash = originalHash;
  delete (window as Record<string, unknown>).electronAPI;
});

describe('flag-gated window routes', () => {
  it('#analytics renders only with the analytics flag', async () => {
    window.location.hash = '#analytics';
    h.flags['env-web-analytics-dashboard'] = true;
    render(<App />);
    expect(await screen.findByTestId('route-analytics')).toBeTruthy();
  });
  it('#analytics without the flag falls through to the main app', async () => {
    window.location.hash = '#analytics';
    render(<App />);
    expect(await screen.findByTestId('toolbar')).toBeTruthy();
    expect(screen.queryByTestId('route-analytics')).toBeNull();
  });
  it('#engagement renders only for admins', async () => {
    window.location.hash = '#engagement';
    h.flags['permission-admin-features'] = true;
    render(<App />);
    expect(await screen.findByTestId('route-engagement')).toBeTruthy();
  });
  it('#engagement for a non-admin falls through to the main app', async () => {
    window.location.hash = '#engagement';
    render(<App />);
    expect(await screen.findByTestId('toolbar')).toBeTruthy();
    expect(screen.queryByTestId('route-engagement')).toBeNull();
  });
});

describe('App shell', () => {
  it('removes its hashchange listener on unmount', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<App />);
    await screen.findByTestId('toolbar');
    unmount();
    expect(remove).toHaveBeenCalledWith('hashchange', expect.any(Function));
  });

  it('records a BridgeInitError when the desktop bridge never appears', async () => {
    delete (window as Record<string, unknown>).electronAPI;
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(3000);
    render(<App />);
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record.mock.calls[0][0]).toMatchObject({
      type: 'system.error', component: 'electron-bridge', level: 'error',
      error: { name: 'BridgeInitError', message: 'Preload did not run in time' },
    });
    expect(h.record.mock.calls[0][0].message).toContain('window.electronAPI not available after 2000ms');
  });

  it('the update prompt is web-only: no loader for it is registered on the desktop target', () => {
    expect(h.loaders.length).toBeGreaterThan(10);
    expect(h.loaders.some((l) => String(l).includes('UpdatePrompt'))).toBe(false);
  });
});

describe('FileViewerApp', () => {
  it('shows "Loading file..." in the padded viewer box until the CLI file arg answers', async () => {
    let settle!: (v: unknown) => void;
    h.getCliFileArg.mockResolvedValueOnce({ type: 'unknown', path: 'x.json' }).mockReturnValueOnce(new Promise((r) => { settle = r; }));
    render(<App />);
    const loading = await screen.findByText('Loading file...');
    expect(loading.className).toBe('app-viewer-padding');
    await act(async () => { settle(null); });
    expect(await screen.findByText(/No file data found/)).toBeTruthy();
  });

  it('records a failed getCliFileArg with the error name, "Error" for a nameless one', async () => {
    h.getCliFileArg.mockResolvedValueOnce({ type: 'unknown', path: 'x.json' }).mockRejectedValueOnce({});
    render(<App />);
    expect(await screen.findByText(/No file data found/)).toBeTruthy();
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'FileViewer', level: 'error', message: 'getCliFileArg failed', error: { name: 'Error' } });
  });
});

describe('the toolbar-pane fallback set (t/4722)', () => {
  it('lists every tab that mounts its own toolbar pane', () => {
    expect([...tabsWithOwnToolbarPane(BUILTIN_AI_CONTEXT)].sort()).toEqual(['accelerationist', 'chat', 'conflicts', 'cruxes', 'debate', 'safetyist', 'situations', 'skeptic']);
  });
  it('a tab with its own pane never needs the fallback; one without needs it only when a panel is open', () => {
    for (const tab of tabsWithOwnToolbarPane(BUILTIN_AI_CONTEXT)) expect(tabNeedsToolbarFallback(tab, 'panel', BUILTIN_AI_CONTEXT)).toBe(false);
    expect(tabNeedsToolbarFallback('validation', 'panel', BUILTIN_AI_CONTEXT)).toBe(true);
    expect(tabNeedsToolbarFallback('validation', null, BUILTIN_AI_CONTEXT)).toBe(false);
    expect(tabNeedsToolbarFallback('situations', null, BUILTIN_AI_CONTEXT)).toBe(false);
  });
});

describe('MainApp', () => {
  it('while loading it shows the loading screen and none of the app', async () => {
    setStore({ loading: true });
    const { container } = render(<App />);
    expect(await screen.findByTestId('loading-screen')).toBeTruthy();
    expect(container.querySelector('.app')).toBeNull();
  });

  it('once loaded it renders the shell markup and calls useFocusNodeRequests', async () => {
    const { container } = render(<App />);
    await screen.findByTestId('toolbar');
    expect(screen.queryByTestId('loading-screen')).toBeNull();
    expect(h.focusNodeRequests).toHaveBeenCalled();
    expect(container.querySelector('div.app > div.mobile-header')).not.toBeNull();
    expect(container.querySelector('.mobile-header .mobile-header-title')?.textContent).toBe('AI Rosetta Stone');
    expect(container.querySelector('div.app > div.app-body > .tab-column > div.tab-content')).not.toBeNull();
    expect(container.querySelector('.app-body > [data-testid="toolbar"]')).not.toBeNull();
  });

  it('shows the background-loading banner only while perspectives are loading in the background', async () => {
    setStore({ backgroundLoading: true });
    const { rerender } = render(<App />);
    expect(await screen.findByTestId('background-banner')).toBeTruthy();
    setStore({ backgroundLoading: false });
    rerender(<App />);
    expect(screen.queryByTestId('background-banner')).toBeNull();
  });

  const SLOTS: Array<[string, string]> = [
    ['rosetta-stone', 'tab-rosetta-stone'], ['accelerationist', 'pov-accelerationist'], ['safetyist', 'pov-safetyist'], ['skeptic', 'pov-skeptic'],
    ['situations', 'tab-situations'], ['conflicts', 'tab-conflicts'], ['cruxes', 'tab-cruxes'], ['debate', 'tab-debate'], ['chat', 'tab-chat'],
    ['validation', 'tab-validation'], ['organizations', 'tab-organizations'], ['inquiry', 'tab-inquiry'],
  ];
  it.each(SLOTS)('the %s tab mounts exactly its own content (%s)', async (activeTab, testId) => {
    setStore({ activeTab });
    const { container } = render(<App />);
    expect(await screen.findByTestId(testId)).toBeTruthy();
    const mounted = Array.from(container.querySelectorAll('.tab-content [data-testid]')).map((el) => el.getAttribute('data-testid')).filter((id) => id !== 'tab-bar');
    expect(mounted).toEqual([testId]);
  });

  it('the op-eds tab needs the op-eds flag; the summaries tab needs the summaries flag', async () => {
    setStore({ activeTab: 'opeds' });
    const a = render(<App />);
    await screen.findByTestId('toolbar');
    expect(screen.queryByTestId('tab-opeds')).toBeNull();
    a.unmount();
    h.opedsFlag = true;
    const b = render(<App />);
    expect(await screen.findByTestId('tab-opeds')).toBeTruthy();
    b.unmount();
    h.opedsFlag = false;
    setStore({ activeTab: 'summaries' });
    const c = render(<App />);
    await screen.findByTestId('toolbar');
    expect(screen.queryByTestId('tab-summaries')).toBeNull();
    c.unmount();
    h.flags['env-electron-summaries'] = true;
    render(<App />);
    expect(await screen.findByTestId('tab-summaries')).toBeTruthy();
  });

  it('a perspective tab sits in the POV shell under its tab bar; a tool tab does not', async () => {
    setStore({ activeTab: 'accelerationist' });
    const a = render(<App />);
    await screen.findByTestId('pov-accelerationist');
    expect(a.container.querySelector('.pov-tab-shell > [data-testid="tab-bar"]')).not.toBeNull();
    expect(a.container.querySelector('.pov-tab-shell > .pov-tab-shell-body > [data-testid="pov-accelerationist"]')).not.toBeNull();
    a.unmount();
    setStore({ activeTab: 'validation' });
    const b = render(<App />);
    await screen.findByTestId('tab-validation');
    expect(b.container.querySelector('.pov-tab-shell')).toBeNull();
  });

  it('an open toolbar panel on a tab without its own pane renders the fallback panel instead of the tab', async () => {
    setStore({ activeTab: 'validation', toolbarPanel: 'settings' });
    const { container } = render(<App />);
    expect(await screen.findByTestId('toolbar-pane-settings')).toBeTruthy();
    expect(container.querySelector('.list-panel.list-panel-full')).not.toBeNull();
    expect(screen.queryByTestId('tab-validation')).toBeNull();
  });
});
