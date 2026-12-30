// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useState, Suspense, type ReactNode } from 'react';
import './App.css';
import { HideOnHome } from './components/home/HideOnHome';
import { api } from '@bridge';
import { useAppZoom } from './hooks/useAppZoom';
import ErrorBoundary from '../../../lib/electron-shared/components/ErrorBoundary';
import { useTaxonomyStore } from './hooks/useTaxonomyStore';
import { useAppRoute } from './routing/useAppRoute';
import { LocationBarHost } from './components/navigation/LocationBarHost';
import { Toolbar } from './components/shared/Toolbar';
import { TabBar } from './components/shared/TabBar';
import { SaveBar } from './components/sync/SaveBar';
import { SaveConflictBanner } from './components/sync/SaveConflictBanner';
import { PolicyRecountNotice } from './components/PolicyRecountNotice';
import { PovTab } from './components/taxonomy/PovTab';
import { useTopic } from './topic/TopicProvider';
import { isCampTab } from './navigation/campTabs';
import type { Pov } from './types/taxonomy';
import type { TopicContext } from '@lib/topic/browser';
import { WhatsNewToast } from './components/settings/WhatsNewToast';
import { HelpDialog } from './components/settings/HelpDialog';
import { PerspectiveProfileHost } from './components/perspectiveProfile/PerspectiveProfileHost';
import { RosettaStoneTab } from './components/RosettaStoneTab';
import { PastEditHost } from './app/PastEditHost';


import { initClientConfig } from './lib/clientConfig';
import { initFlightRecorder } from './lib/flightRecorderInit';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { recordingLazy } from './utils/recordingLazy';
import { useBreakpoint } from './hooks/useBreakpoint';
import { useIsTouchDevice } from './hooks/useIsTouchDevice';
import { HamburgerMenu } from './components/shared/HamburgerMenu';
import { useNavigationShortcuts } from './hooks/useNavigationShortcuts';
import { GitProgressBanner } from './components/sync/GitProgressBanner';
import { AnonymousBanner } from './components/community/AnonymousBanner';
import { ResilienceBanner } from './components/shared/ResilienceBanner';
import { QuotaBanner } from './components/shared/QuotaBanner';
import { EmbeddingsStaleBanner } from './components/shared/EmbeddingsStaleBanner';
import { OrphanedTagsBanner } from './components/shared/OrphanedTagsBanner';
import { RetiredModelBanner } from './components/shared/RetiredModelBanner';
import { FreeTierDisclosure, HelperStepsDisclosure } from './components/shared/FreeTierDisclosure';
import { useFeatureFlagStore, useFlag } from './hooks/useFeatureFlags';
import { useTheoryLinkHotkey } from './hooks/useTheoryLinkHotkey';
import { PrecacheToast } from './components/shared/PrecacheToast';
import { RunToastHost } from './components/navigation/RunToastHost';
import { usePrecache } from './hooks/usePrecache';
import { DiagnosticsDrawer } from './components/shared/DiagnosticsDrawer';
import { GlobalDetailPaneHost } from './components/shared/GlobalDetailPaneHost';
import { ToolbarPaneRenderer, PhoneToolClose } from './components/shared/ToolbarPaneRenderer';
import { PRODUCT_NAME } from '@lib/electron-shared/productName';

// Lazy-loaded tab components — only fetched when their tab is selected
const SituationsTab = recordingLazy(() => import('./components/debate/SituationsTab').then(m => ({ default: m.SituationsTab })));
const ConflictsTab = recordingLazy(() => import('./components/conflict/ConflictsTab').then(m => ({ default: m.ConflictsTab })));
const DebateTab = recordingLazy(() => import('./components/debate/DebateTab').then(m => ({ default: m.DebateTab })));
const ChatTab = recordingLazy(() => import('./components/chat/ChatTab').then(m => ({ default: m.ChatTab })));
const OpEdTab = recordingLazy(() => import('./components/opeds/OpEdTab').then(m => ({ default: m.OpEdTab })));
const SummariesTab = recordingLazy(() => import('./components/analysis/SummariesTab').then(m => ({ default: m.SummariesTab })));
const CruxesTab = recordingLazy(() => import('./components/debate/CruxesTab').then(m => ({ default: m.CruxesTab })));
const ValidationTab = recordingLazy(() => import('./components/taxonomy/ValidationTab').then(m => ({ default: m.ValidationTab })));
const UnsourcedNodesPage = recordingLazy(() => import('./components/sourceMark/UnsourcedNodesPage').then(m => ({ default: m.UnsourcedNodesPage })));
const OrganizationsTab = recordingLazy(() => import('./components/organizations/OrganizationsTab').then(m => ({ default: m.OrganizationsTab })));
const InquiryTab = recordingLazy(() => import('./components/inquiry/InquiryTab').then(m => ({ default: m.InquiryTab })));

// Lazy-loaded window/panel components — separate Electron windows or hash routes
const DiagnosticsWindow = recordingLazy(() => import('./components/debate-diagnostics').then(m => ({ default: m.DiagnosticsWindow })));
const PovProgressionWindow = recordingLazy(() => import('./components/PovProgression/PovProgressionWindow').then(m => ({ default: m.PovProgressionWindow })));
const DebatePopoutWindow = recordingLazy(() => import('./components/debate/DebatePopoutWindow').then(m => ({ default: m.DebatePopoutWindow })));
const ChatWindow = recordingLazy(() => import('./components/chat/ChatWindow').then(m => ({ default: m.ChatWindow })));
const PromptDiffWindow = recordingLazy(() => import('./components/chat/PromptDiffWindow').then(m => ({ default: m.PromptDiffWindow })));
const DiffWindow = recordingLazy(() => import('./components/shared/DiffWindow').then(m => ({ default: m.DiffWindow })));
const HarvestDialog = recordingLazy(() => import('./components/shared/HarvestDialog').then(m => ({ default: m.HarvestDialog })));
const AnalyticsDashboard = recordingLazy(() => import('./components/analysis/AnalyticsDashboard').then(m => ({ default: m.AnalyticsDashboard })));
const EngagementDashboard = recordingLazy(() => import('./components/analysis/EngagementDashboard').then(m => ({ default: m.EngagementDashboard })));
const YourActivityPanel = recordingLazy(() => import('./components/analysis/YourActivityPanel').then(m => ({ default: m.YourActivityPanel })));
const CommunityLibrary = recordingLazy(() => import('./components/community/CommunityLibrary').then(m => ({ default: m.CommunityLibrary })));
const AdminPanel = recordingLazy(() => import('./components/settings/AdminPanel').then(m => ({ default: m.AdminPanel })));
const AdminReviewPanel = recordingLazy(() => import('./components/settings/AdminReviewPanel').then(m => ({ default: m.AdminReviewPanel })));

const UpdatePrompt = import.meta.env.VITE_TARGET === 'web'
  ? recordingLazy(() => import('./components/shared/UpdatePrompt').then(m => ({ default: m.UpdatePrompt })))
  : null;


// Build fingerprint — changes every build to verify deployment
const BUILD_FINGERPRINT = `build-${Date.now()}`;
console.log(`[App] BUILD_FINGERPRINT: ${BUILD_FINGERPRINT}`);

// Fetch runtime config before anything that depends on it (resilience, flight recorder)
void initClientConfig();

// Initialize flight recorder as early as possible
initFlightRecorder();

import { initSwEventListener } from './lib/swEventListener';
import { activePovOf, isMobileBreakpoint, showPovHeaderFor } from './app/appHelpers';
import { useOpedsFlag, useReloadTaxonomyRequests, useFocusNodeRequests, useThemeEffect, usePaneSpacingAttr, useBreakpointAttr, useTouchAttr, useScreenshotHotkey } from './app/useAppEffects';
import { useFirstRun } from './app/useFirstRun';
import { useDataUpdates, type DataUpdates } from './app/useDataUpdates';
import { FirstRunGate, LoadingScreen, BackgroundLoadingBanner, DataUpdateBanner } from './app/MainAppParts';
initSwEventListener();


function FileViewerApp() {
  const [fileArg, setFileArg] = useState<{ type: string; path: string; data?: unknown; error?: string } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    console.log('[FileViewer] Requesting CLI file arg...');
    api.getCliFileArg().then((arg) => {
      console.log('[FileViewer] Got CLI arg:', arg ? { type: arg.type, path: arg.path, hasData: !!arg.data, dataKeys: arg.data ? Object.keys(arg.data as Record<string, unknown>) : [] } : null);
      setFileArg(arg as { type: string; path: string; data?: unknown; error?: string } | null);
      setLoading(false);
    }).catch(err => {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'FileViewer',
        level: 'error',
        message: 'getCliFileArg failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      setLoading(false);
    });
  }, []);

  console.log('[FileViewer] Render — loading:', loading, 'fileArg:', fileArg?.type, 'hasData:', !!fileArg?.data);

  return renderFileViewerContent(fileArg, loading);
}

function getHarvestCount(value: unknown): number {
  return (value as unknown[])?.length ?? 0;
}

function renderHarvest(fileArg: { type: string; path: string; data?: unknown; error?: string }) {
  const harvestData = fileArg.data as Record<string, unknown>;
  const counts = {
    conflicts: getHarvestCount(harvestData.conflicts),
    steelmans: getHarvestCount(harvestData.steelmans),
    verdicts: getHarvestCount(harvestData.verdicts),
    concepts: getHarvestCount(harvestData.concepts),
  };
  console.log('[FileViewer] Rendering harvest with data:', counts);
  return (
    <div className="app-harvest-wrap">
      <h2 className="app-harvest-title">Harvest Review</h2>
      <p className="app-harvest-path">File: {fileArg.path}</p>
      <p className="app-harvest-items">
        Items: {counts.conflicts} conflicts,
        {' '}{counts.steelmans} steelmans,
        {' '}{counts.verdicts} verdicts,
        {' '}{counts.concepts} concepts
      </p>
      <Suspense fallback={null}><HarvestDialog onClose={() => window.close()} fileData={harvestData} /></Suspense>
    </div>
  );
}

function renderFileViewerContent(fileArg: { type: string; path: string; data?: unknown; error?: string } | null, loading: boolean) {
  if (loading) return <div className="app-viewer-padding">Loading file...</div>;
  if (fileArg?.error) return <div className="app-viewer-error">Error loading file: {fileArg.error}<br/>Path: {fileArg.path}</div>;
  if (fileArg?.type === 'diagnostics' && fileArg.data) {
    return <Suspense fallback={null}><DiagnosticsWindow initialData={fileArg.data as Record<string, unknown>} /></Suspense>;
  }
  if (fileArg?.type === 'harvest' && fileArg.data) return renderHarvest(fileArg);
  return <div className="app-viewer-padding">
    No file data found.
    <pre className="app-viewer-pre">{JSON.stringify(fileArg, null, 2)}</pre>
  </div>;
}

// t/4722: Chat, Conflicts, Cruxes, Debate, Situations and the POV tabs mount their own
// ToolbarPaneRenderer (list-pane layout, isFullWidthPanel()). Every other tab never did, so a
// Tools-menu pick there set toolbarPanel and highlighted the menu item but rendered nothing.
// MainApp's fallback is derived from this single set, instead of a mount per missing tab — the
// drift that caused the bug in the first place, and the next new tab would repeat it. Exported
// so the regression test can assert it covers every tab, not just the ones known at the time.
// t/2727: the camp tabs are the topic's own (its keys), so the set is a function of the topic, not a list naming the AI camps.
const TOOL_TABS_WITH_OWN_TOOLBAR_PANE = ['situations', 'conflicts', 'cruxes', 'debate', 'chat'];
export function tabsWithOwnToolbarPane(topic: TopicContext): string[] {
  return [...TOOL_TABS_WITH_OWN_TOOLBAR_PANE, ...topic.campKeys];
}

export function tabNeedsToolbarFallback(activeTab: string, toolbarPanel: string | null, topic: TopicContext): boolean {
  return toolbarPanel !== null && !tabsWithOwnToolbarPane(topic).includes(activeTab);
}

/** The main tab-content body: the t/4722 toolbar-pane fallback, the POV tab shell, or the tab
 *  itself. Kept out of MainApp so MainApp stays within its complexity budget. */
function TabBody({ activeTab, toolbarPanel, showPovHeader, children }: {
  activeTab: string;
  toolbarPanel: string | null;
  showPovHeader: boolean;
  children: ReactNode;
}) {
  const topic = useTopic();
  if (tabNeedsToolbarFallback(activeTab, toolbarPanel, topic)) {
    return (
      <div className="list-panel list-panel-full">
        <PhoneToolClose />
        <ToolbarPaneRenderer panel={toolbarPanel} />
      </div>
    );
  }
  if (showPovHeader) {
    return (
      <div className="pov-tab-shell">
        <TabBar />
        <div className="pov-tab-shell-body">{children}</div>
      </div>
    );
  }
  return <>{children}</>;
}

export function App() {
  const [hash, setHash] = useState(window.location.hash);
  const analyticsFlag = useFlag('env-web-analytics-dashboard');
  const isAdmin = useFlag('permission-admin-features');
  const communityFlag = useFlag('env-web-community-library');
  const adminLegacyFlag = useFlag('env-web-admin-legacy');

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => { void useFeatureFlagStore.getState().refresh(); }, []);

  // F1-to-nearest TheoryLink — registered before the popout early-returns so it
  // covers the main app and every window mode App renders (t/2343).
  useTheoryLinkHotkey();

  // t/2767: defer all child mounts until window.electronAPI is ready.
  // In web mode bridgeReady starts true (no preload exists), so the gate is transparent.
  // Inline polling (not imported waitForElectronAPI) to avoid bundling electron-bridge into
  // the web build. clearInterval in cleanup handles StrictMode's discarded first mount.
  const [bridgeReady, setBridgeReady] = useState(import.meta.env.VITE_TARGET === 'web');
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  useEffect(() => {
    if (import.meta.env.VITE_TARGET === 'web') return;
    if (window.electronAPI) { setBridgeReady(true); return; }
    const TIMEOUT_MS = 2000;
    const start = performance.now();
    let done = false;
    const id = setInterval(() => {
      if (window.electronAPI) {
        clearInterval(id);
        if (done) return; done = true;
        getGlobalRecorder()?.record({
          type: 'lifecycle', component: 'electron-bridge', level: 'info',
          message: `bridge-available after ${Math.round(performance.now() - start)}ms`,
          data: { preloadTimestamp: window.electronAPI.preloadTimestamp },
        });
        setBridgeReady(true);
      } else if (performance.now() - start > TIMEOUT_MS) {
        clearInterval(id);
        if (done) return; done = true;
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'electron-bridge', level: 'error',
          message: `window.electronAPI not available after ${TIMEOUT_MS}ms — preload may have failed`,
          error: { name: 'BridgeInitError', message: 'Preload did not run in time' },
        });
        setBridgeError('Desktop bridge unavailable — restart the app');
      }
    }, 5);
    return () => { clearInterval(id); done = true; };
  }, []);

  if (bridgeError) return <div className="app-bridge-error">{bridgeError}</div>;
  if (!bridgeReady) return null;

  // Try to render a specialized window/panel route
  const windowRoute = _tryRenderWindowRoute(hash, analyticsFlag, isAdmin, communityFlag, adminLegacyFlag);
  if (windowRoute) return windowRoute;

  // Route between CLI file viewer and main app
  return <ErrorBoundary buildInfo={BUILD_FINGERPRINT}><AppRouter /></ErrorBoundary>;
}

interface WindowRouteEntry {
  pattern: string | RegExp;
  component: React.ComponentType<any>;
  flagRequired?: 'analytics' | 'admin' | 'community' | 'adminLegacy';
}

const WINDOW_ROUTES: WindowRouteEntry[] = [
  { pattern: /^#diagnostics-window/, component: DiagnosticsWindow },
  { pattern: '#pov-progression-window', component: PovProgressionWindow },
  { pattern: /^#debate-window/, component: DebatePopoutWindow },
  { pattern: /^#prompt-diff-window/, component: PromptDiffWindow },
  { pattern: /^#diff-window/, component: DiffWindow },
  { pattern: /^#chat-window/, component: ChatWindow },
  { pattern: '#analytics', component: AnalyticsDashboard, flagRequired: 'analytics' },
  { pattern: '#engagement', component: EngagementDashboard, flagRequired: 'admin' },
  { pattern: '#your-activity', component: YourActivityPanel },
  { pattern: '#community', component: CommunityLibrary, flagRequired: 'community' },
  { pattern: '#admin', component: AdminReviewPanel },
  { pattern: '#admin-legacy', component: AdminPanel, flagRequired: 'adminLegacy' },
];

function _matchWindowRoute(hash: string, pattern: string | RegExp): boolean {
  if (typeof pattern === 'string') return hash === pattern;
  return pattern.test(hash);
}

function _checkFlagGate(flagRequired: string | undefined, flags: Record<string, boolean>): boolean {
  if (!flagRequired) return true;
  return flags[flagRequired] || false;
}

function _tryRenderWindowRoute(hash: string, analyticsFlag: boolean, isAdmin: boolean, communityFlag: boolean, adminLegacyFlag: boolean): ReactNode {
  const flags: Record<string, boolean> = {
    analytics: analyticsFlag,
    admin: isAdmin,
    community: communityFlag,
    adminLegacy: adminLegacyFlag,
  };

  for (const route of WINDOW_ROUTES) {
    if (_matchWindowRoute(hash, route.pattern) && _checkFlagGate(route.flagRequired, flags)) {
      const Component = route.component;
      // t/1398: every routed window (the debate pop-out, the standalone chat) can open a Perspective profile, so each carries the one host.
      return <ErrorBoundary buildInfo={BUILD_FINGERPRINT}><Suspense fallback={null}><Component /></Suspense><PerspectiveProfileHost /></ErrorBoundary>;
    }
  }

  return null;
}

/** Handles CLI-mode detection — hooks are always called in same order */
function AppRouter() {
  const [cliMode, setCliMode] = useState<boolean | null>(null);
  useEffect(() => {
    void api.getCliFileArg().then(arg => setCliMode(!!arg));
  }, []);

  if (cliMode === null) return null; // loading
  if (cliMode) return <FileViewerApp />;
  return <MainApp />;
}

/** Main taxonomy editor application */
/** The perspective and Rosetta Stone tabs (eagerly loaded, one slot each so a switch between perspectives remounts). */
function EagerTabs({ activeTab }: { activeTab: string }) {
  const topic = useTopic();
  return (
    <>
      {activeTab === 'rosetta-stone' && <RosettaStoneTab />}
      {isCampTab(topic, activeTab) && <PovTab key={activeTab} pov={activeTab as Pov} />}
    </>
  );
}

function LazyTabsA({ activeTab }: { activeTab: string }) {
  return (
    <>
      {activeTab === 'situations' && <SituationsTab />}
      {activeTab === 'conflicts' && <ConflictsTab />}
      {activeTab === 'cruxes' && <CruxesTab />}
      {activeTab === 'debate' && <DebateTab />}
      {activeTab === 'chat' && <ChatTab />}
    </>
  );
}

function LazyTabsB({ activeTab, opedsFlag, summariesFlag }: { activeTab: string; opedsFlag: boolean; summariesFlag: boolean }) {
  return (
    <>
      {activeTab === 'opeds' && opedsFlag && <OpEdTab />}
      {activeTab === 'summaries' && summariesFlag && <SummariesTab />}
      {activeTab === 'validation' && <ValidationTab />}
      {activeTab === 'organizations' && <OrganizationsTab />}
      {activeTab === 'without-evidence' && <UnsourcedNodesPage />}
      {activeTab === 'inquiry' && <InquiryTab />}
    </>
  );
}

function MainTabContent({ activeTab, opedsFlag, summariesFlag }: { activeTab: string; opedsFlag: boolean; summariesFlag: boolean }) {
  return (
    <>
      <EagerTabs activeTab={activeTab} />
      <Suspense fallback={<div className="loading" role="status"><div className="loading-title">Loading...</div></div>}>
        <LazyTabsA activeTab={activeTab} />
        <LazyTabsB activeTab={activeTab} opedsFlag={opedsFlag} summariesFlag={summariesFlag} />
      </Suspense>
    </>
  );
}

/** The always-mounted layer above the content: banners, then the data-update banner. */
function AppBanners({ updates }: { updates: DataUpdates }) {
  return (
    <>
      <GitProgressBanner />
      <HideOnHome><AnonymousBanner /></HideOnHome>
      <ResilienceBanner />
      <QuotaBanner />
      <EmbeddingsStaleBanner />
      <OrphanedTagsBanner />
      <RetiredModelBanner />
      <HideOnHome><FreeTierDisclosure /></HideOnHome><HelperStepsDisclosure />
      <DataUpdateBanner updates={updates} />
    </>
  );
}

function MobileHeader({ onOpenMenu }: { onOpenMenu: () => void }) {
  return (
    <div className="mobile-header">
      <button className="mobile-header-hamburger" onClick={onOpenMenu} aria-label="Open menu">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
        </svg>
      </button>
      <span className="mobile-header-title">{PRODUCT_NAME}</span>
    </div>
  );
}

function MainApp() {
  const topic = useTopic();
  const { activeTab, loading, backgroundLoading, loadingProgress, loadAll, colorScheme, paneSpacing, zoomLevel, zoomIn, zoomOut, zoomReset, toolbarPanel } = useTaxonomyStore();
  useAppRoute(); // t/3486: restore a deep-linked in-app view (e.g. /opeds/:setId) at boot + popstate.
  useNavigationShortcuts(); // t/4640: Alt+←/→ (Cmd+[/] on macOS) and mouse buttons 4/5 for back/forward
  const summariesFlag = useFlag('env-electron-summaries');
  const opedsFlag = useOpedsFlag();
  const breakpoint = useBreakpoint();
  const isTouch = useIsTouchDevice();
  const isMobile = isMobileBreakpoint(breakpoint);
  const [hamburgerOpen, setHamburgerOpen] = useState(false);
  const { progress: precacheProgress, cancel: cancelPrecache, dismiss: dismissPrecache } = usePrecache(activePovOf(activeTab, topic), topic);
  const [showChangelogHelp, setShowChangelogHelp] = useState(false);
  const firstRun = useFirstRun(loadAll);
  const updates = useDataUpdates(loading);
  useReloadTaxonomyRequests();
  useFocusNodeRequests();
  useThemeEffect(colorScheme);
  useAppZoom(zoomLevel, zoomIn, zoomOut, zoomReset); // t/163: one zoom model
  usePaneSpacingAttr(paneSpacing);

  // Close hamburger when leaving mobile breakpoints
  useEffect(() => {
    if (!isMobile) setHamburgerOpen(false);
  }, [isMobile]);

  useBreakpointAttr(breakpoint);
  useTouchAttr(isTouch);
  useScreenshotHotkey();

  if (firstRun.showFirstRun) return <FirstRunGate firstRun={firstRun} />;
  if (loading) return <LoadingScreen progress={loadingProgress} />;

  // POV/Taxonomy tab header (Accelerationist/Safetyist/Skeptic) renders inside the content
  // column (t/2857) so the left nav rail spans full window height, matching Debate/Chat/Op-Eds.
  // showPovHeader mirrors the original TabBar visibility condition exactly. Layout-only.
  const showPovHeader = showPovHeaderFor(activeTab, toolbarPanel);

  return (
    <div className="app">
      {backgroundLoading && <BackgroundLoadingBanner progress={loadingProgress} />}
      <AppBanners updates={updates} />
      <MobileHeader onOpenMenu={() => setHamburgerOpen(true)} />
      <div className="app-body">
        <Toolbar />
        {/* t/4640: column wrapper puts the LocationBar above .tab-content (a row flexbox),
            not beside it as a narrow left column. */}
        <div className="tab-column">
          <LocationBarHost />
          <div className="tab-content">
            <PastEditHost place={`${activeTab}|${toolbarPanel ?? ''}`}>
              <TabBody activeTab={activeTab} toolbarPanel={toolbarPanel} showPovHeader={showPovHeader}>
                <MainTabContent activeTab={activeTab} opedsFlag={opedsFlag} summariesFlag={summariesFlag} />
              </TabBody>
            </PastEditHost>
          </div>
        </div>
        {/* One app-level ref → DetailPane host for every main tab in this shell (t/1987).
            A ref-link click in PovTab/Situations/Conflicts/Cruxes/Debate sets the global
            selectedRef; this single right-rail pane resolves it. Standalone Chat / debate
            popout / EntityBrowser keep their own panes (separate contexts). */}
        <GlobalDetailPaneHost />
      </div>
      <SaveBar />
      <SaveConflictBanner />
      <PolicyRecountNotice />
      {isMobile && <HamburgerMenu isOpen={hamburgerOpen} onClose={() => setHamburgerOpen(false)} />}
      {UpdatePrompt && !loading && <Suspense fallback={null}><UpdatePrompt /></Suspense>}
      <PrecacheToast progress={precacheProgress} onCancel={cancelPrecache} onDismiss={dismissPrecache} />
      <RunToastHost />
      <PerspectiveProfileHost />
      <HideOnHome><WhatsNewToast onOpenChangelog={() => setShowChangelogHelp(true)} /></HideOnHome>
      {showChangelogHelp && <HelpDialog onClose={() => setShowChangelogHelp(false)} initialTab="changelog" />}
      {isMobile && <DiagnosticsDrawer />}
    </div>
  );
}
