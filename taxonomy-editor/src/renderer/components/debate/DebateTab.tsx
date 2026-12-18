// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useHomeNewDebateRequest } from './useHomeNewDebateRequest';
import { useEffect, useRef, useState, useCallback, useMemo, useSyncExternalStore } from 'react';
import { subscribeRunning, runningCountByTool } from '../../navigation/runningSignal';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useShallow } from 'zustand/react/shallow';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useCommunityStore } from '../../hooks/useCommunityStore';
import type { CommunityDebate } from '../../hooks/useCommunityStore';
import { useResizablePanel } from '../../hooks/useResizablePanel';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useMobileNav } from '../../hooks/useMobileNav';
import { NewDebateDialog } from './NewDebateDialog';
import { DebateWorkspace } from '../debate-workspace';
import { ExportDropdown } from './ExportDropdown';
import { useDebateBriefExports, useRowBriefExport, type BriefTarget } from './DebateBriefExports';
import { useFlag } from '../../hooks/useFeatureFlags';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { SearchPreview } from '../edge-browser/SearchPreview';
import { PromptDetailPanel } from '../chat/PromptsPanel';
import type { PromptCatalogEntry } from '../../data/promptCatalog';
import { PROMPT_CATALOG } from '../../data/promptCatalog';
import { ToolbarPaneRenderer, isFullWidthPanel, PhoneToolClose } from '../shared/ToolbarPaneRenderer';
import { TheoryLink } from '../shared/TheoryLink';
import { LineageDetailView } from '../shared/LineageDetailView';
import type { DebateAudience, DebateSession, SpeakerId } from '../../types/debate';
import { DebateGettingStarted } from './DebateGettingStarted';
import { POVER_INFO, normalizeDebateOrigin } from '@lib/debate/types';
import { ParameterHistoryPanel } from '../analysis/ParameterHistoryPanel';
import { usePreferencesStore } from '../../store/preferencesStore';
import { api, isElectronMode } from '@bridge';
import { trackExport } from '../../lib/analyticsEmitter';
// Condition 1 (t/2305): useBriefTimeoutEvents + toast/dialog removed from DebateTab.
// DebatePopoutWindow already mounts its own useBriefTimeoutEvents — the correct home.
// activeDebateId is never set in table mode (no loadDebate on row click) → events
// would match every debate (guard always falsy), producing orphan toasts here.
import type { SessionRowData } from './debateSessionTypes';
import { LibraryListPage } from '../shared/LibraryListPage';
import type { LibraryEditModeAction, LibraryRowEditAction } from '../shared/LibraryListPage.types';
import { useDialog } from '../shared/useDialog'; // t/4901
import { buildDebateLibraryConfig, debateSafeTitle } from './debateLibraryConfig';
import { BulkDeleteDialog } from './DebateBulkDeleteDialog';
import { loadDocument } from '../../utils/loadDocument';
import { HomeExampleBar } from './HomeExampleBar';
import './DebateTab.css';
import { absolutePageAddress } from '../../lib/siteAddress';
import { stripRestorePoint } from '@lib/debate/restorePoint'; // t/2473
import { isCommunityDebate, isAlreadyCommunityError, ALREADY_COMMUNITY_MESSAGE } from '../../lib/isCommunityDebate'; // t/2467
/** t/4563 starter-chip prefill; t/831 adds the source debate's audience for 'Debate this question'. */
type DebatePrefill = { topic: string; povers?: readonly SpeakerId[]; audience?: DebateAudience; sourceType?: 'document' | 'url' };

// Prop-type aliases derived from the hooks/stores so the extracted presentational
// sub-components stay in lockstep with the source types (no cross-boundary imports).
type NavApi = ReturnType<typeof useMobileNav>;
type AuthStatus = ReturnType<typeof useAuthStatus>;
type ResizablePanel = ReturnType<typeof useResizablePanel>;
type CopyDebateFn = (type: 'chats' | 'debates', communityId: string) => Promise<string>;

// Props for the library-list left panel — thin now that header/tabs/search/table/actions all
// live inside <LibraryListPage> (t/3705). Just the resizable-panel chrome + the config it needs.
interface DebateLibraryPanelProps {
  width: number;
  fullWidth: boolean;
  setListCollapsed: Dispatch<SetStateAction<boolean>>;
  config: ReturnType<typeof buildDebateLibraryConfig>;
  myRows: SessionRowData[];
  myLoading: boolean;
  communityRows: CommunityDebate[];
  communityLoading: boolean;
  onOpenMy: (id: string) => void;
  onOpenCommunity: (id: string) => void;
  intro: ReactNode;
  /** t/843: kept mounted but hidden while table mode shows a debate in the library's slot. */
  hidden?: boolean;
}

// Shared prop bag for the right (detail) pane subtree.
interface DebateRightPaneProps {
  toolbarPanel: string | null;
  promptInspectorActive: boolean;
  onMouseDown: ResizablePanel['onMouseDown'];
  onTouchStart: ResizablePanel['onTouchStart'];
  searchPreviewId: string | null;
  setSearchPreviewId: Dispatch<SetStateAction<string | null>>;
  selectedPromptEntry: PromptCatalogEntry | null;
  lineagePreviewValue: string | null;
  setLineagePreviewValue: Dispatch<SetStateAction<string | null>>;
  isPhone: boolean;
  activeDebate: DebateSession | null;
  selectedCommunityDebate: CommunityDebate | null;
  /** Which variant was last opened — drives the detail-pane branch on phone now that tab
   *  selection lives inside <LibraryListPage> and DebateTab has no visibility into it (t/3705#7,
   *  gap 1 still open with Rosetta re: anon-tab suppression; this is the "which item is showing"
   *  question, orthogonal to that). */
  lastOpenedVariant: 'my' | 'community';
  nav: NavApi;
  handleExport: (format?: string) => void;
  exportStatus: string | null;
  handleNewDebate: () => Promise<void>;
  /** t/824: 'Debate this question' in the synthesis panel opens the New debate dialog with the topic filled in. */
  handleDebateTopic: (topic: string) => void;
}

// t/4678/t/4683: `inquiryJobId` is a legacy sibling of `origin`, not nested under it (persisted by
// the web host's old persistInquiryDebateSession as `{ ...session, origin: 'inquiry', inquiryJobId: jobId }`)
// — normalizeDebateOrigin (t/4679) needs both to recover `inquiry_id` from an old string-origin
// session. New sessions already carry the typed object and ignore the second argument.
function debateOrigin(debate: DebateSession): ReturnType<typeof normalizeDebateOrigin> {
  return normalizeDebateOrigin(debate.origin, (debate as unknown as { inquiryJobId?: unknown }).inquiryJobId);
}

const PHASE_LABELS: Record<string, string> = {
  setup: 'Setup',
  clarification: 'Awaiting input',
  'edit-claims': 'Editing',
  opening: 'Opening',
  debate: 'Active',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

const SOURCE_TYPE_LABELS: Record<string, string> = {
  topic: 'Topic',
  document: 'Document',
  url: 'Web URL',
  situations: 'Cross-cutting',
};

const POVER_LABELS: Record<string, { label: string; color: string }> = {
  accelerationist: { label: POVER_INFO.accelerationist.label, color: POVER_INFO.accelerationist.color },
  safetyist: { label: POVER_INFO.safetyist.label, color: POVER_INFO.safetyist.color },
  skeptic: { label: POVER_INFO.skeptic.label, color: POVER_INFO.skeptic.color },
  user: { label: 'You', color: 'var(--color-user)' }, // t/2498: the one 'You' colour
};

function formatDateLong(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/**
 * Picks the correct session loader for pdf/markdown export (t/2400).
 * Exported for unit testing — do not call from outside DebateTab.
 */
export function resolveExportLoader(
  rowSession: Pick<SessionRowData, 'id' | 'community'>,
  loadPersonal: (id: string) => Promise<unknown>,
  loadCommunity: (id: string) => Promise<unknown>,
): Promise<unknown> {
  return rowSession.community ? loadCommunity(rowSession.id) : loadPersonal(rowSession.id);
}

export function DebateTab() {
  const {
    sessions, sessionsLoading, loadSessions,
    activeDebateId, activeDebate, loadDebate, deleteDebate, renameDebate, setActiveCommunityDebate,
    closeCommunityDebateSignal, pendingOpenCommunityId, clearPendingOpenCommunity,
  } = useDebateStore(
    useShallow(s => ({
      sessions: s.sessions, sessionsLoading: s.sessionsLoading, loadSessions: s.loadSessions,
      activeDebateId: s.activeDebateId, activeDebate: s.activeDebate, loadDebate: s.loadDebate, deleteDebate: s.deleteDebate, renameDebate: s.renameDebate,
      setActiveCommunityDebate: s.setActiveCommunityDebate,
      closeCommunityDebateSignal: s.closeCommunityDebateSignal,
      pendingOpenCommunityId: s.pendingOpenCommunityId, clearPendingOpenCommunity: s.clearPendingOpenCommunity,
    }))
  );
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [pendingExportFormat, setPendingExportFormat] = useState<string | null>(null);
  // Condition 2 (t/2305): tracks which row session triggered a pdf/markdown export
  // (so ExportOptionsDialog can load + export the correct session, not activeDebate).
  const [pendingExportSession, setPendingExportSession] = useState<SessionRowData | null>(null);
  const [selectedPromptEntry, setSelectedPromptEntry] = useState<PromptCatalogEntry | null>(PROMPT_CATALOG[0]);
  const [promptInspectorActive, setPromptInspectorActive] = useState(false);
  const { toolbarPanel } = useTaxonomyStore();
  const { width, onMouseDown, onTouchStart } = useResizablePanel();
  const breakpoint = useBreakpoint();
  const isPhone = breakpoint === 'phone' || breakpoint === 'phone-lg';
  const isTablet = breakpoint === 'tablet' || breakpoint === 'tablet-lg';
  const nav = useMobileNav();
  const [showNewDialog, setShowNewDialog] = useState(false);
  // t/4563: starter-chip prefill for NewDebateDialog — null means today's unprefilled open.
  // t/831: `audience` is the source debate's, when 'Debate this question' opened it.
  const [debatePrefill, setDebatePrefill] = useState<DebatePrefill | null>(null);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [listCollapsed, setListCollapsed] = useState(false);
  const [searchPreviewId, setSearchPreviewId] = useState<string | null>(null);
  const [lineagePreviewValue, setLineagePreviewValue] = useState<string | null>(null);
  // Which variant was last opened — <LibraryListPage> owns tab selection internally now, so this
  // is DebateTab's own record of "which detail to show on phone" (t/3705#7).
  const [lastOpenedVariant, setLastOpenedVariant] = useState<'my' | 'community'>('my');
  const { debates: communityDebates, loading: communityLoading, fetchDebates: fetchCommunityDebates, copyItem, removeItem, renameItem } = useCommunityStore();
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [selectedCommunityDebate, setSelectedCommunityDebate] = useState<CommunityDebate | null>(null);
  const auth = useAuthStatus();

  // t/4563: shared by the unprefilled "+ New Debate" path and the getting-started chips, so the
  // quota pre-check lives once. Returns whether the caller may proceed to open the dialog.
  const checkDebateQuota = useCallback(async (): Promise<boolean> => {
    setQuotaError(null);
    try {
      const quota = await api.getDebateQuotaStatus();
      if (!quota.allowed) {
        setQuotaError(`Debate limit reached (${quota.current}/${quota.limit}). Delete existing debates to free up quota.`);
        return false;
      }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-tab', level: 'warn', message: 'Quota pre-check failed — opening dialog anyway', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    }
    return true;
  }, []);

  const handleNewDebate = useCallback(async () => {
    if (!(await checkDebateQuota())) return;
    setDebatePrefill(null);
    setShowNewDialog(true);
  }, [checkDebateQuota]);

  const handlePickDebateStarter = useCallback(async (topic: string, povers?: readonly SpeakerId[], audience?: DebateAudience) => {
    if (!(await checkDebateQuota())) return;
    setDebatePrefill({ topic, povers, audience });
    setShowNewDialog(true);
  }, [checkDebateQuota]);

  // t/831: a question from the open debate's synthesis keeps that debate's audience (read at click time).
  const handleDebateTopic = useCallback((topic: string) => {
    void handlePickDebateStarter(topic, undefined, useDebateStore.getState().activeDebate?.audience);
  }, [handlePickDebateStarter]);

  useHomeNewDebateRequest(checkDebateQuota, setDebatePrefill, setShowNewDialog); // t/1491: Home's New Debate request
  const closeNewDebateDialog = useCallback(() => {
    setShowNewDialog(false);
    setDebatePrefill(null);
  }, []);

  // Custom sort order (persisted to localStorage)
  const [customOrder, setCustomOrder] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('debate-custom-order');
      return saved ? JSON.parse(saved) : [];
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-tab',
        level: 'warn',
        message: 'Failed to load custom debate order from localStorage',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return [];
    }
  });

  const saveCustomOrder = useCallback((order: string[]) => {
    setCustomOrder(order);
    localStorage.setItem('debate-custom-order', JSON.stringify(order));
  }, []);

  // Apply custom ordering: sessions not yet in the custom order (e.g. newly
  // created debates) float to the top in server order (newest-first), followed
  // by manually-ordered sessions in their saved order. This keeps a user's
  // drag-arrangement intact while ensuring new debates are immediately visible
  // instead of being buried below a long custom-ordered list.
  const orderedSessions = useMemo(() => {
    if (customOrder.length === 0) return sessions;
    const orderMap = new Map(customOrder.map((id, i) => [id, i]));
    const ordered = [...sessions].sort((a, b) => {
      const ai = orderMap.get(a.id);
      const bi = orderMap.get(b.id);
      if (ai !== undefined && bi !== undefined) return ai - bi;
      if (ai !== undefined) return 1;  // a is pinned, b is new — new (b) first
      if (bi !== undefined) return -1; // b is pinned, a is new — new (a) first
      return 0; // both unordered — keep server order (newest-first)
    });
    return ordered;
  }, [sessions, customOrder]);

  const moveSession = useCallback((id: string, direction: 'up' | 'down') => {
    // Build full order array from current display order
    const ids = orderedSessions.map(s => s.id);
    const idx = ids.indexOf(id);
    if (idx < 0) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= ids.length) return;
    [ids[idx], ids[targetIdx]] = [ids[targetIdx], ids[idx]];
    saveCustomOrder(ids);
  }, [orderedSessions, saveCustomOrder]);

  const exitEditMode = useCallback(() => {
    setEditMode(false);
    setSelectedIds(new Set());
    setRenamingId(null);
  }, []);

  useEffect(() => {
    void loadSessions();
    void fetchCommunityDebates();
  }, [loadSessions, fetchCommunityDebates]);

  // t/4888: mirror the local Community selection into the store (as a trimmed {id, title} —
  // placeOf.ts needs nothing more) so it can give an open community debate an up-crumb.
  useEffect(() => {
    setActiveCommunityDebate(selectedCommunityDebate ? { id: selectedCommunityDebate.id, title: selectedCommunityDebate.title } : null);
  }, [selectedCommunityDebate, setActiveCommunityDebate]);

  // t/4800 (fixed under t/4888, Design review prod regression): clear in-place selection state
  // when navigating back to /debate (no ID). The original fix listened for `hashchange`, but
  // this app's router uses `history.pushState`/`popstate`, never the hash — so that listener
  // never fired for any in-app navigation, including the breadcrumb's "up" click, and once the
  // t/4888 precedence flip made placeOf.ts check activeCommunityDebate FIRST, a stale
  // selectedCommunityDebate meant "up" visibly did nothing (Design, t/4888#6). DEBATE_ROUTE.restore()
  // (appRoutes.ts) now bumps closeCommunityDebateSignal on every arrival at /debate; this effect
  // is the only thing that can reach this component's own local state in response.
  // t/843: the phone's own view stack goes back to the list too — otherwise Back left the stack on
  // 'detail'/'debate' with nothing selected, and the phone showed the empty pane over the list.
  // Read through a ref, never as a dep: nav.reset changes identity when the breakpoint crosses
  // phone/tablet, and re-running this effect then would clear an open selection (Quality, #5673).
  const navRef = useRef(nav);
  navRef.current = nav;
  useEffect(() => {
    if (closeCommunityDebateSignal > 0) {
      setSelectedCommunityDebate(null);
      setLastOpenedVariant('my');
      navRef.current.reset();
    }
  }, [closeCommunityDebateSignal]);
  usePhoneStackFollowsOpenItem(nav, isPhone, lastOpenedVariant, selectedCommunityDebate, activeDebate);

  // Condition 2 (t/2305): runExport accepts explicit `session` so table rows can pass
  // their own data directly — `activeDebate` from the store is not loaded on row click,
  // so falling back to it would produce a no-op for per-row Export/Share actions.
  const runExport = useCallback(async (
    format: string,
    exportOptions?: { includeTaxonomyRefs?: boolean; includeReasoning?: boolean },
    session?: unknown,
  ) => {
    const target = session ?? activeDebate;
    if (!target) return;
    const targetId = (target as { id?: string }).id ?? '';
    try {
      const result = await api.exportDebateToFile(
        target,
        format as 'json' | 'markdown' | 'text' | 'pdf' | 'package',
        exportOptions,
      );
      if (!result.cancelled && result.filePath) {
        setExportStatus(`Exported to ${result.filePath}`);
        trackExport(format, targetId);
        setTimeout(() => setExportStatus(null), 4000);
      }
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-tab',
        level: 'error',
        message: 'Debate export failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setExportStatus(`Export failed: ${err}`);
      setTimeout(() => setExportStatus(null), 4000);
    }
  }, [activeDebate]);

  // Phone / DebateWorkspace inline export path (activeDebate is set via handleSelect).
  const handleExport = (format: string = 'json') => {
    if (!activeDebate) return;
    if (format === 'markdown' || format === 'pdf') {
      setPendingExportFormat(format);
      setPendingExportSession(null); // activeDebate path — no pendingExportSession
      return;
    }
    void runExport(format);
  };

  // ── Table row handlers (t/2305) ──────────────────────────────────────────────

  // Per-row export — loads full session on demand so the main process has transcript
  // data for markdown/pdf formatters (summary alone is insufficient for rich formats).
  const handleRowExport = useCallback(async (session: SessionRowData, format: string) => {
    if (format === 'markdown' || format === 'pdf') {
      // Need options dialog first; stash session so onConfirm can use it.
      setPendingExportFormat(format);
      setPendingExportSession(session);
      return;
    }
    try {
      const full = await api.loadDebateSession(session.id);
      await runExport(format, undefined, full);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-tab',
        level: 'error',
        message: 'Row export: failed to load full session',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setExportStatus(`Export failed: ${err}`);
      setTimeout(() => setExportStatus(null), 4000);
    }
  }, [runExport]);

  // Per-row share (My tab) — loads full session, then submits to community.
  const handleRowShare = useCallback(async (session: SessionRowData): Promise<void> => {
    const full = await api.loadDebateSession(session.id);
    await api.submitToCommunity('debate', stripRestorePoint(full as object)); // t/2473
  }, []);

  // Per-row export for community debates.
  const handleRowCommunityExport = useCallback(async (cd: CommunityDebate, format: string) => {
    if (format === 'markdown' || format === 'pdf') {
      setPendingExportFormat(format);
      setPendingExportSession({ id: cd.id, title: cd.title, updated_at: cd.updated_at, phase: cd.phase ?? '', created_at: cd.updated_at, community: true });
      return;
    }
    try {
      const full = await api.loadCommunityDebateSession(cd.id);
      await runExport(format, undefined, full);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-tab',
        level: 'error',
        message: 'Community row export: failed to load session',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setExportStatus(`Export failed: ${err}`);
      setTimeout(() => setExportStatus(null), 4000);
    }
  }, [runExport]);

  const rowBrief = useRowBriefExport(isElectronMode());

  // t/4691: row click opens in place (a t/4640 place, /debate/:id via placeOf()'s existing
  // `debate` resolver reading `activeDebate`) instead of a popout window — ⧉/Ctrl-click still go
  // through the shell's openPlaceInNewWindow via debateLibraryConfig's itemPlace (#4319),
  // unaffected by this. Phone additionally pushes its own nav-stack entry (pre-existing, unrelated
  // to t/4640 — Debate's phone layer uses useMobileNav, not the shell's history).
  const handleOpenMy = useCallback((id: string) => {
    if (id !== activeDebateId) {
      setSelectedCommunityDebate(null);
      void loadDebate(id);
    }
    setLastOpenedVariant('my');
    if (isPhone) nav.push({ view: 'debate', id });
  }, [isPhone, activeDebateId, loadDebate, nav]);

  // t/4888 (Design review): opening Community must NOT null activeDebate/activeDebateId — it
  // risks a debate round in flight. placeOf.ts's debate resolver instead gives
  // activeCommunityDebate precedence when set; only opening a My item clears the community
  // selection (above), not the other direction. (Also: #4581/DebateUI must not write a community
  // debate into activeDebate either — Design flagged the same hazard there.)
  const handleOpenCommunity = useCallback((id: string) => {
    const cd = communityDebates.find(c => c.id === id) ?? null;
    setSelectedCommunityDebate(cd);
    setLastOpenedVariant('community');
    if (isPhone && cd) nav.push({ view: 'detail', id });
  }, [isPhone, communityDebates, nav]);

  // t/4888 (Design review, prod regression): DEBATE_ITEM_ROUTE's `?community=1` restore (Back,
  // Reload, a pasted URL) can't reach this component's local state directly, so it hands off the
  // resolved id via pendingOpenCommunityId (mirrors OpEdTab's pendingOpen). By the time this
  // fires the route has already confirmed the id against the community store, so communityDebates
  // only needs to have caught up — it's in this effect's deps for exactly that: a cold boot where
  // this component's own fetchCommunityDebates() hasn't resolved yet re-runs this once it has.
  useEffect(() => {
    if (!pendingOpenCommunityId) return;
    if (!communityDebates.some(c => c.id === pendingOpenCommunityId)) return;
    handleOpenCommunity(pendingOpenCommunityId);
    clearPendingOpenCommunity();
  }, [pendingOpenCommunityId, communityDebates, handleOpenCommunity, clearPendingOpenCommunity]);

  const handleCopyCommunity = useCallback(async (cd: CommunityDebate): Promise<void> => {
    setCopyingId(cd.id);
    try {
      await copyItem('debates', cd.id);
      void loadSessions();
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-tab',
        level: 'error',
        message: 'Failed to copy community debate',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
    } finally {
      setCopyingId(null);
    }
  }, [copyItem, loadSessions]);

  // Per-row edit-mode affordances — rename + reorder, preserved as icon descriptors per the
  // shared contract (t/3705#2, LibraryRowEditAction). Position/boundary comes from customOrder,
  // matching moveSession's own semantics — independent of whatever sort LibraryListPage applies.
  const rowActions = useCallback((row: SessionRowData): LibraryRowEditAction[] => {
    const ids = orderedSessions.map(s => s.id);
    const idx = ids.indexOf(row.id);
    const title = debateSafeTitle(row);
    return [
      { icon: 'rename', label: `Rename "${title}"`, onClick: () => setRenamingId(row.id) },
      { icon: 'moveUp', label: `Move "${title}" up`, disabled: idx <= 0, onClick: () => moveSession(row.id, 'up') },
      { icon: 'moveDown', label: `Move "${title}" down`, disabled: idx === -1 || idx === ids.length - 1, onClick: () => moveSession(row.id, 'down') },
    ];
  }, [orderedSessions, moveSession]);

  // Bulk-action bar — same All/None/Delete/Reset-Order/Done set as today, as button descriptors
  // (t/3705#2). Community-row clicks can't reach onToggleSelect in normal use (edit mode only
  // ever activates from the My-tab header), but guard defensively anyway: LibraryListPage has no
  // tab-switch hook to auto-exit edit mode (t/3705#7), so a stray id can't reach bulk delete.
  const editModeActions: LibraryEditModeAction[] = [
    { label: 'All', onClick: () => setSelectedIds(new Set(sessions.map(s => s.id))) },
    { label: 'None', onClick: () => setSelectedIds(new Set()) },
    ...(selectedIds.size > 0 ? [{ label: `Delete ${selectedIds.size}`, variant: 'danger' as const, onClick: () => setShowBulkDeleteConfirm(true) }] : []),
    ...(customOrder.length > 0 ? [{ label: 'Reset Order', onClick: () => saveCustomOrder([]) }] : []),
    { label: 'Done', onClick: exitEditMode },
  ];

  const libraryConfig = buildDebateLibraryConfig({
    // Anon users can create/save/list their own debates — server persists them via
    // anonymousSessionStore and GET /api/debates returns them (debateStore.ts:135, confirmed
    // t/3705#7 gap 1 investigation, p/501#22). Gating +New on `!auth?.anonymous` (today's
    // behavior, inherited pre-t/3705) hid a real capability; not carrying that bug forward.
    onNew: () => { void handleNewDebate(); },
    editModeActive: editMode,
    onEditModeEnter: () => setEditMode(true),
    onEditModeExit: exitEditMode,
    editModeActions,
    selectedIds,
    onToggleSelect: (id) => setSelectedIds(prev => {
      if (!sessions.some(s => s.id === id)) return prev; // guard: see comment above
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    }),
    rowActions,
    onRename: (id, title) => { void renameDebate(id, title); },
    renamingId,
    setRenamingId,
    onExportMy: (row, fmt) => { void handleRowExport(row, fmt); },
    onExportCommunity: (row, fmt) => { void handleRowCommunityExport(row, fmt); },
    onShare: handleRowShare, hasCustomOrder: customOrder.length > 0, // t/1741: a saved My order stands over newest-first
    onCopy: (row) => { void handleCopyCommunity(row); },
    // t/4898 (Design t/4898#4): admin rename/delete on Community rows.
    adminRename: (cd, title) => { renameItem('debates', cd.id, title).catch((err: unknown) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-tab', level: 'error', message: 'Failed to admin-rename community debate', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); }); },
    // t/50: return the promise and rethrow after recording, so LibraryListPage's bulk delete (t/49) sees failures.
    adminDelete: (cd, reason) => removeItem('debates', cd.id, reason).catch((err: unknown) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-tab', level: 'error', message: 'Failed to admin-delete community debate', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); throw err; }),
    showCopy: () => !auth?.anonymous,
    onBrief: (row) => rowBrief.openRowBrief({ id: row.id, title: debateSafeTitle(row), phase: row.phase ?? '' }),
    briefWebOnly: isElectronMode(),
  });

  const rightPaneProps: DebateRightPaneProps = {
    toolbarPanel, promptInspectorActive, onMouseDown, onTouchStart, searchPreviewId,
    setSearchPreviewId, selectedPromptEntry, lineagePreviewValue, setLineagePreviewValue,
    isPhone, activeDebate, selectedCommunityDebate, lastOpenedVariant, nav, handleExport,
    exportStatus, handleNewDebate, handleDebateTopic,
  };

  // Table mode: no toolbarPanel active and not phone — list is full-width, no inline detail.
  // Phone still gets the right pane for DebateWorkspace navigation (Condition 3).
  const isTableMode = !toolbarPanel && !isPhone;

  return (
    <div className={[
      'two-column',
      isPhone ? 'phone-mode' : '',
      isTablet ? 'tablet-mode' : '',
      (isPhone ? nav.current.view !== 'list' : false) && !toolbarPanel ? 'has-selection' : '',
      isTableMode ? 'debate-tab-table-mode' : '',
    ].filter(Boolean).join(' ')}>
      {/* Left pane: Session list OR toolbar panel (Search, Prompts, etc.) */}
      {toolbarPanel ? (
        <ToolbarLeftPanel
          toolbarPanel={toolbarPanel}
          promptInspectorActive={promptInspectorActive}
          width={width}
          isPhone={isPhone}
          setSearchPreviewId={setSearchPreviewId}
          setLineagePreviewValue={setLineagePreviewValue}
          setSelectedPromptEntry={setSelectedPromptEntry}
          setPromptInspectorActive={setPromptInspectorActive}
        />
      ) : (listCollapsed && !isPhone) ? (
        <div className="pane-collapsed pane-collapsed-list" onClick={() => setListCollapsed(false)} title="Expand list">
          <span className="pane-collapsed-label">Debates</span>
        </div>
      ) : (
        <DebateTableMode
          isTableMode={isTableMode}
          activeDebate={activeDebate}
          selectedCommunityDebate={selectedCommunityDebate}
          lastOpenedVariant={lastOpenedVariant}
          handleExport={handleExport}
          exportStatus={exportStatus}
          handleDebateTopic={handleDebateTopic}
          libraryPanelProps={{
            width, fullWidth: isTableMode, setListCollapsed, config: libraryConfig,
            myRows: orderedSessions, myLoading: sessionsLoading,
            communityRows: communityDebates, communityLoading: communityLoading,
            onOpenMy: handleOpenMy, onOpenCommunity: handleOpenCommunity,
            intro: <DebateGettingStarted hasNoDebates={orderedSessions.length === 0} onPickStarter={handlePickDebateStarter} />,
          }}
        />
      )}

      {/* Right pane: toolbar detail or phone workspace — hidden in desktop table mode */}
      {!isTableMode && <DebateRightPane {...rightPaneProps} />}

      {quotaError && (
        <div className="debate-error debate-tab-quota-error">
          <span>{quotaError}</span>
          <button className="debate-tab-quota-dismiss" onClick={() => setQuotaError(null)}>&times;</button>
        </div>
      )}
      {showNewDialog && (
        <NewDebateDialogHost
          prefill={debatePrefill}
          onClose={closeNewDebateDialog}
        />
      )}
      {pendingExportFormat && (
        <ExportOptionsDialog
          format={pendingExportFormat}
          onCancel={() => { setPendingExportFormat(null); setPendingExportSession(null); }}
          onConfirm={(opts) => {
            const fmt = pendingExportFormat;
            const rowSession = pendingExportSession;
            setPendingExportFormat(null);
            setPendingExportSession(null);
            if (rowSession) {
              // Table row export — load full session then export (Condition 2). Keyed off
              // pendingExportSession, set unconditionally by handleRowExport/handleRowCommunityExport
              // regardless of mode — not off activeDebate, which t/4691 can now also set in table mode.
              resolveExportLoader(rowSession, api.loadDebateSession, api.loadCommunityDebateSession).then(full => {
                void runExport(fmt, opts, full);
              }).catch((err: Error) => {
                getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-tab', level: 'error', message: 'Row pdf/md export: failed to load session', error: { name: err.name ?? 'Error', message: String(err), stack: err.stack } });
                setExportStatus(`Export failed: ${err}`);
                setTimeout(() => setExportStatus(null), 4000);
              });
            } else {
              // Phone / detail-pane path — activeDebate is already loaded.
              void runExport(fmt, opts);
            }
          }}
        />
      )}
      {rowBrief.rowBriefNode}
      {showBulkDeleteConfirm && (
        <BulkDeleteDialog
          sessions={sessions}
          selectedIds={selectedIds}
          setShowBulkDeleteConfirm={setShowBulkDeleteConfirm}
          setEditMode={setEditMode}
          setSelectedIds={setSelectedIds}
          deleteDebate={deleteDebate}
        />
      )}
      {/* BriefTimeoutToast + BriefTimeoutDialog removed (Condition 1, t/2305).
          DebatePopoutWindow already mounts its own copies — the correct home. */}
    </div>
  );
}

/** t/878 (Design): crossing a breakpoint never changes what is open. useMobileNav's phone stack
 *  restarts at 'list' whenever the breakpoint enters phone (rotating back to portrait, or a phone
 *  deep link to a My debate), so with a debate open the phone showed the list under the debate's
 *  URL and header. When the phone stack is on 'list' while an item is open, step into it. Back
 *  still works: DEBATE_ROUTE clears the selection and resets the stack in the same pass, so
 *  nothing is open by the time this runs again. */
function usePhoneStackFollowsOpenItem(
  nav: ReturnType<typeof useMobileNav>,
  isPhone: boolean,
  variant: 'my' | 'community',
  community: { id: string } | null,
  my: { id: string } | null,
): void {
  const onList = nav.current.view === 'list';
  const { push } = nav;
  const view = variant === 'community' ? 'detail' : 'debate';
  const id = (variant === 'community' ? community : my)?.id;
  useEffect(() => {
    if (isPhone && onList && id) push({ view, id });
  }, [isPhone, onList, view, id, push]);
}

// ── Toolbar left panel (Search / Prompts / Lineage / etc.) ──

function ToolbarLeftPanel({
  toolbarPanel, promptInspectorActive, width, isPhone,
  setSearchPreviewId, setLineagePreviewValue, setSelectedPromptEntry, setPromptInspectorActive,
}: {
  toolbarPanel: string | null;
  promptInspectorActive: boolean;
  width: number;
  isPhone: boolean;
  setSearchPreviewId: Dispatch<SetStateAction<string | null>>;
  setLineagePreviewValue: Dispatch<SetStateAction<string | null>>;
  setSelectedPromptEntry: Dispatch<SetStateAction<PromptCatalogEntry | null>>;
  setPromptInspectorActive: Dispatch<SetStateAction<boolean>>;
}) {
  return (
    <div className={`list-panel${isFullWidthPanel(toolbarPanel, promptInspectorActive) ? ' list-panel-full' : ''}`}
         // eslint-disable-next-line local/no-inline-style -- dynamic: resizable panel width, conditional undefined
         style={isFullWidthPanel(toolbarPanel, promptInspectorActive) ? undefined : { width }}>
      {isPhone && <PhoneToolClose />}
      <ToolbarPaneRenderer
        panel={toolbarPanel}
        onSelectResult={(id) => setSearchPreviewId(id)}
        onSelectLineageValue={setLineagePreviewValue}
        onSelectPrompt={setSelectedPromptEntry}
        onInspectorToggle={setPromptInspectorActive}
      />
    </div>
  );
}

// ── Debate library panel — thin resizable-panel chrome + the shared list component (t/3705) ──
//
// Header row 1 (title/Edit/+New), tabs+search, grid, row interaction, and the entire actions
// column all live inside <LibraryListPage> now — this wrapper supplies only what has nowhere
// else to go: the resizable-width style, and the collapse-chevron + TheoryLink docs-link that
// the handoff doesn't describe and the shared header has no slot for (t/3705#7 gap 3, TL ruling
// p/501#20 — page-owned strip, no contract change).
//
// Known gap, not yet raised: in Electron, community debates aren't supported and today's
// DebateCommunityList short-circuits to an explanatory notice instead of an empty table. The
// shared component's EmptyStateRow has no per-variant custom-message hook, so Electron users see
// the generic "No community debates yet." here instead. Flagging for whoever reviews this file
// rather than working around it by suppressing the Community tab (a bigger behavior change).
// Thin host so the debatePrefill?.topic / debatePrefill?.povers optional-chains live in their
// own function scope, not DebateTab's own complexity count (local/complexity-budget) — mirrors
// ChatTab's NewChatDialogHost.
function NewDebateDialogHost({ prefill, onClose }: {
  prefill: DebatePrefill | null;
  onClose: () => void;
}) {
  return <NewDebateDialog onClose={onClose} initialTopic={prefill?.topic} initialPovers={prefill?.povers} initialAudience={prefill?.audience} initialSourceType={prefill?.sourceType} />;
}

// t/4691: the left pane's own branching (toolbar-panel/collapsed handled by the caller; this
// covers table mode's library-vs-in-place-detail choice, plus the phone library fallback),
// pulled out of DebateTab so DebateTab's own complexity doesn't absorb it (local/complexity-
// budget) — same reasoning as NewDebateDialogHost above, mirrors Chat's ChatTableMode (t/4690).
function DebateTableMode({
  isTableMode, activeDebate, selectedCommunityDebate, lastOpenedVariant, handleExport, exportStatus, handleDebateTopic, libraryPanelProps,
}: {
  isTableMode: boolean;
  activeDebate: DebateSession | null;
  selectedCommunityDebate: CommunityDebate | null;
  lastOpenedVariant: 'my' | 'community';
  handleExport: (format?: string) => void;
  exportStatus: string | null;
  handleDebateTopic: (topic: string) => void;
  libraryPanelProps: DebateLibraryPanelProps;
}) {
  const showDetail = isTableMode && !!(activeDebate || selectedCommunityDebate);
  // t/843 (Design, t/843#2): the library stays mounted, only hidden, while a debate is open in its
  // slot — so Back returns to the same tab, search text and scroll position instead of a fresh list.
  return (
    <>
      {showDetail && (
        <DebateTableDetail
          activeDebate={activeDebate}
          selectedCommunityDebate={selectedCommunityDebate}
          lastOpenedVariant={lastOpenedVariant}
          handleExport={handleExport}
          exportStatus={exportStatus}
          handleDebateTopic={handleDebateTopic}
        />
      )}
      <DebateLibraryPanel {...libraryPanelProps} hidden={showDetail} />
    </>
  );
}

// t/4691: table mode's in-place detail — shown full-width in the library's slot once a row opens
// an item, plus the first-open hint above it. For My debates, render the active workspace (matching
// phone behavior, t/4799). For Community debates, show the detail card (not yet loaded as workspace).
function DebateTableDetail({
  activeDebate, selectedCommunityDebate, lastOpenedVariant, handleExport, exportStatus, handleDebateTopic,
}: {
  activeDebate: DebateSession | null;
  selectedCommunityDebate: CommunityDebate | null;
  lastOpenedVariant: 'my' | 'community';
  handleExport: (format?: string) => void;
  exportStatus: string | null;
  handleDebateTopic: (topic: string) => void;
}) {
  return (
    <div className="debate-tab-table-detail">
      {lastOpenedVariant === 'community' && selectedCommunityDebate ? (
        <>
          {/* t/1192: table mode is every non-phone layout without a side panel, so the example bar has to live here too (it was only in DebateDetailPane, the side-panel layout, and never showed on desktop). */}
          <HomeExampleBar search={window.location.search} onAsk={() => useTaxonomyStore.getState().setActiveTab('inquiry')} />
          <CommunityDebateDetail debate={selectedCommunityDebate} onExport={handleExport} exportStatus={exportStatus} />
        </>
      ) : activeDebate ? (
        <>
          <HomeExampleBar search={window.location.search} onAsk={() => useTaxonomyStore.getState().setActiveTab('inquiry')} />
          <DebateWorkspace onExport={handleExport} exportStatus={exportStatus} onDebateTopic={handleDebateTopic} />
        </>
      ) : null}
    </div>
  );
}

function DebateLibraryPanel(props: DebateLibraryPanelProps) {
  const {
    width, fullWidth, setListCollapsed, config, myRows, myLoading, communityRows, communityLoading,
    onOpenMy, onOpenCommunity, intro, hidden,
  } = props;
  return (
    // eslint-disable-next-line local/no-inline-style -- dynamic: resizable panel width, omitted in fullWidth/table mode
    <div className="list-panel debate-session-list" hidden={hidden} style={fullWidth ? undefined : { width }}>
      {/* t/2153: the strip keeps only the chevron, and is not rendered in fullWidth (no empty bar above the title) */}
      {!fullWidth && <div className="debate-lib-accessory-strip"><button className="pane-collapse-btn" onClick={() => setListCollapsed(true)} title="Collapse" aria-label="Collapse panel">&lsaquo;</button></div>}
      <LibraryListPage
        config={config}
        myRows={myRows}
        myLoading={myLoading}
        communityRows={communityRows}
        communityLoading={communityLoading}
        onOpenMy={onOpenMy}
        onOpenCommunity={onOpenCommunity}
        intro={<><div className="theory-link-row theory-link-row-flush"><TheoryLink docPath="docs/debate-system-overview.md" text="Debate system overview" /></div>{intro}</>}
        defaultCommunityOnWeb
        restoreKey="debate"
      />
    </div>
  );
}

// ── Right pane (context-dependent) ──

function DebateRightPane(props: DebateRightPaneProps) {
  const {
    toolbarPanel, promptInspectorActive, onMouseDown, onTouchStart, searchPreviewId,
    setSearchPreviewId, selectedPromptEntry, lineagePreviewValue, setLineagePreviewValue,
  } = props;
  return isFullWidthPanel(toolbarPanel, promptInspectorActive) ? null
    : toolbarPanel === 'search' ? (
    <>
      <div className="resize-handle" onMouseDown={onMouseDown} onTouchStart={onTouchStart} />
      <div className="detail-panel">
        <SearchPreview searchPreviewId={searchPreviewId} onClear={() => setSearchPreviewId(null)} />
      </div>
    </>
  ) : (toolbarPanel === 'prompts' && !promptInspectorActive) ? (
    <>
      <div className="resize-handle" onMouseDown={onMouseDown} onTouchStart={onTouchStart} />
      <div className="detail-panel">
        <PromptDetailPanel entry={selectedPromptEntry} />
      </div>
    </>
  ) : toolbarPanel === 'lineage' ? (
    <>
      <div className="resize-handle" onMouseDown={onMouseDown} onTouchStart={onTouchStart} />
      <div className="detail-panel">
        <LineageDetailView value={lineagePreviewValue} onSelectValue={setLineagePreviewValue} />
      </div>
    </>
  ) : toolbarPanel ? (
    <>
      <div className="resize-handle" onMouseDown={onMouseDown} onTouchStart={onTouchStart} />
      <div className="detail-panel">
        <div className="detail-panel-empty">Select an item in the {toolbarPanel} panel</div>
      </div>
    </>
  ) : (
    <DebateDetailPane {...props} />
  );
}

function DebateDetailPane(props: DebateRightPaneProps) {
  const {
    onMouseDown, onTouchStart, isPhone, activeDebate, selectedCommunityDebate,
    lastOpenedVariant, handleExport, exportStatus, handleNewDebate, handleDebateTopic,
  } = props;
  const debateAuth = useAuthStatus();
  return (
    <>
      <div className="resize-handle" onMouseDown={onMouseDown} onTouchStart={onTouchStart} />
      <div className="detail-panel">
        {lastOpenedVariant === 'community' && selectedCommunityDebate ? (
          <>
            <HomeExampleBar search={window.location.search} onAsk={() => useTaxonomyStore.getState().setActiveTab('inquiry')} />
            <CommunityDebateDetail debate={selectedCommunityDebate} onExport={handleExport} exportStatus={exportStatus} />
          </>
        ) : activeDebate ? (
          isPhone ? (
            <><HomeExampleBar search={window.location.search} onAsk={() => useTaxonomyStore.getState().setActiveTab('inquiry')} /><DebateWorkspace onExport={handleExport} exportStatus={exportStatus} onDebateTopic={handleDebateTopic} /></>
          ) : (
            <>
            <HomeExampleBar search={window.location.search} onAsk={() => useTaxonomyStore.getState().setActiveTab('inquiry')} />
            <DebateDetailSummary
              debate={activeDebate}
              onOpenWindow={() => api.openDebateWindow(activeDebate.id).catch((err) => {
                getGlobalRecorder()?.record({
                  type: 'system.error',
                  component: 'debate-tab',
                  level: 'warn',
                  message: 'Failed to open debate popout window — debate stays inline',
                  error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
                });
              })}
              onExport={handleExport}
              exportStatus={exportStatus}
            />
            </>
          )
        ) : (
          <div className="debate-empty-state">
            <h2>Perspective Debater</h2>
            <p>Select a debate from the list or create a new one.</p>
            {!debateAuth?.anonymous && (
              <button className="btn" onClick={handleNewDebate}>
                + New Debate
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

// ── Debate Detail Summary ──

function DebateDetailSummary({
  debate,
  onOpenWindow,
  onExport,
  exportStatus,
}: {
  debate: DebateSession;
  onOpenWindow: () => void;
  onExport: (format: string) => void;
  exportStatus: string | null;
}) {
  const [showCalibration, setShowCalibration] = useState(false);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  // Brief Export (t/2805, T7) — web-only v1; the menu item signals web-only on desktop.
  const brief = useDebateBriefExports(debate, isElectronMode());
  // Calibration is an admin/power-user tool — show only for admins (t/1036).
  // Desktop (Electron) owners are admin-equivalent; web requires the admin flag.
  // useFlag is a hook — call it unconditionally, never inside the `||` short-circuit
  // (rules-of-hooks, t/2299); a conditional call crashed the debate popup (t/2298).
  const adminFlag = useFlag('permission-admin-features');
  const showAdminControls = isElectronMode() || adminFlag;
  const viewMode = usePreferencesStore(s => s.viewMode);
  const topic = debate.topic.final || debate.topic.refined || debate.topic.original;

  const handleShare = useCallback(async () => {
    try {
      setShareStatus('Submitting...');
      const { submissionId } = await api.submitToCommunity('debate', stripRestorePoint(debate)); // t/2473
      setShareStatus(`Shared! (${submissionId.slice(0, 8)})`);
      setTimeout(() => setShareStatus(null), 4000);
    } catch (err: unknown) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-detail-summary',
        level: 'error',
        message: 'Failed to share debate to community',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      const msg = isAlreadyCommunityError(err) ? ALREADY_COMMUNITY_MESSAGE : err instanceof Error ? err.message : String(err);
      setShareStatus(`Failed: ${msg}`);
      setTimeout(() => setShareStatus(null), 4000);
    }
  }, [debate]);

  return (
    <div className="debate-detail-summary">
      <div className="debate-detail-header">
        <div>
          <h2 className="debate-detail-title">{debate.title}</h2>
          <span className="debate-tab-detail-id">{debate.id}</span>
        </div>
        <span className={`debate-phase-badge phase-${debate.phase}`}>
          {PHASE_LABELS[debate.phase] || debate.phase}
        </span>
      </div>

      <div className="debate-detail-actions">
        <button className="btn btn-primary" onClick={onOpenWindow}>
          Open in Window
        </button>
        <div className="debate-detail-povers">
          {debate.active_povers.map(p => {
            const info = POVER_LABELS[p] ?? { label: p, color: 'var(--text-muted)' };
            return (
              // eslint-disable-next-line local/no-inline-style -- dynamic: pover accent border color
              <span key={p} className="debate-detail-pover" style={{ borderColor: info.color }}>
                {info.label}
              </span>
            );
          })}
        </div>
        <div className="debate-tab-spacer" />
        <ExportDropdown onExport={onExport} onBrief={brief.openBrief} briefWebOnly={isElectronMode()} />
        {showAdminControls && viewMode !== 'simple' && (
          <button className="btn" onClick={() => setShowCalibration(!showCalibration)}>
            Calibration
          </button>
        )}
        {!isCommunityDebate(debate) && (
          <button className="btn" onClick={handleShare} disabled={!!shareStatus}>
            {shareStatus || 'Share to Community'}
          </button>
        )}
        {exportStatus && <span className="debate-detail-export-status">{exportStatus}</span>}
      </div>

      {brief.node}

      {showCalibration && viewMode !== 'simple' && (
        <ParameterHistoryPanel onClose={() => setShowCalibration(false)} />
      )}

      {/* Topic — full width, scrollable */}
      <div className="debate-detail-topic-row">
        <h3>Topic</h3>
        <div className="debate-detail-topic-scroll">
          <p className="debate-detail-topic">{topic}</p>
          {debate.topic.refined && debate.topic.refined !== debate.topic.original && (
            <p className="debate-detail-topic-original">
              <span className="debate-detail-label">Original:</span> {debate.topic.original}
            </p>
          )}
        </div>
      </div>

      <div className="debate-detail-grid">
        {viewMode !== 'simple' && <DebateStatsSection debate={debate} />}

        {viewMode !== 'simple' && (
          <div className="debate-detail-section">
            <h3>Timestamps</h3>
            <div className="debate-detail-meta-row">
              <span className="debate-detail-label">Created:</span>
              <span>{formatDateLong(debate.created_at)}</span>
            </div>
            <div className="debate-detail-meta-row">
              <span className="debate-detail-label">Updated:</span>
              <span>{formatDateLong(debate.updated_at)}</span>
            </div>
          </div>
        )}

        {viewMode !== 'simple' && <DebateSourceSection debate={debate} />}

        {viewMode !== 'simple' && <DebateConfigSection debate={debate} />}
      </div>
    </div>
  );
}

function DebateStatsSection({ debate }: { debate: DebateSession }) {
  const turnCount = debate.transcript?.filter(t => t.type === 'statement' || t.type === 'opening').length ?? 0;
  const anNodeCount = debate.argument_network?.nodes?.length ?? 0;
  const anEdgeCount = debate.argument_network?.edges?.length ?? 0;

  return (
    <div className="debate-detail-section">
      <h3>Statistics</h3>
      <div className="debate-detail-stats">
        <div className="debate-detail-stat">
          <span className="debate-detail-stat-value">{turnCount}</span>
          <span className="debate-detail-stat-label">Turns</span>
        </div>
        {anNodeCount > 0 && (
          <div className="debate-detail-stat">
            <span className="debate-detail-stat-value">{anNodeCount}</span>
            <span className="debate-detail-stat-label">Arguments</span>
          </div>
        )}
        {anEdgeCount > 0 && (
          <div className="debate-detail-stat">
            <span className="debate-detail-stat-value">{anEdgeCount}</span>
            <span className="debate-detail-stat-label">Relations</span>
          </div>
        )}
        {debate.neutral_evaluations && debate.neutral_evaluations.length > 0 && (
          <div className="debate-detail-stat">
            <span className="debate-detail-stat-value">{debate.neutral_evaluations.length}</span>
            <span className="debate-detail-stat-label">Evaluations</span>
          </div>
        )}
      </div>
    </div>
  );
}

function DebateSourceSection({ debate }: { debate: DebateSession }) {
  return (
    <div className="debate-detail-section">
      <h3>Source</h3>
      <div className="debate-detail-meta-row">
        <span className="debate-detail-label">Type:</span>
        <span>{SOURCE_TYPE_LABELS[debate.source_type] ?? debate.source_type}</span>
      </div>
      {debate.source_ref && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Reference:</span>
          <span className="debate-detail-source-ref" title={debate.source_ref}>
            {debate.source_type === 'document'
              ? debate.source_ref.split('/').pop()
              : debate.source_ref}
          </span>
        </div>
      )}
    </div>
  );
}

const ORIGIN_MODE_LABELS: Record<string, string> = {
  cli: 'CLI (headless runner)',
  gui: 'GUI (Electron app)',
  inquiry: 'Ask a Question', // t/4678/t/4683: the tool's name (Design review t/4683#6), was mislabeled "GUI" for the legacy string origin
};

export function DebateConfigSection({ debate }: { debate: DebateSession }) {
  if (!(debate.audience || debate.debate_model || debate.protocol_id || debate.origin)) return null;
  const origin = debateOrigin(debate);
  return (
    <div className="debate-detail-section">
      <h3>Configuration</h3>
      {origin && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Created via:</span>
          <span>{ORIGIN_MODE_LABELS[origin.mode] ?? origin.mode}</span>
        </div>
      )}
      {debate.origin?.command && (
        <div className="debate-detail-meta-row debate-tab-command-row">
          <span className="debate-detail-label">Command:</span>
          <code className="debate-tab-command-code">{debate.origin.command}</code>
        </div>
      )}
      {debate.audience && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Audience:</span>
          <span>{debate.audience.replace(/_/g, ' ')}</span>
        </div>
      )}
      {debate.debate_model && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Model:</span>
          <span>{debate.debate_model}</span>
        </div>
      )}
      {debate.protocol_id && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Protocol:</span>
          <span>{debate.protocol_id}</span>
        </div>
      )}
      {debate.model_tier && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Model Tier:</span>
          <span>{debate.model_tier}</span>
        </div>
      )}
      {/* t/196#37: a copy's config is not the owner's run config, so the exclusion row is hidden for copies. */}
      {!(debate as DebateSession & { copied_from_community?: string }).copied_from_community && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Well-tested exclusion:</span>
          <span>{debate.exclude_greatest_hits ? 'On' : 'Off'}</span>
        </div>
      )}
      {debate.speaker_models && Object.keys(debate.speaker_models).length > 0 && (
        <div className="debate-tab-speaker-models">
          <span className="debate-detail-label debate-tab-speaker-models-label">Speaker Models:</span>
          <table className="debate-tab-speaker-table">
            <thead>
              <tr className="debate-tab-speaker-thead-row">
                <th className="debate-tab-speaker-th">Speaker</th>
                <th className="debate-tab-speaker-th">Model</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(debate.speaker_models).map(([speaker, model]) => (
                <tr key={speaker} className="debate-tab-speaker-tbody-row">
                  <td className="debate-tab-speaker-td">{speaker}</td>
                  <td className="debate-tab-speaker-td-model">{model}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Community Debate Detail ──

// t/1520/t/4672: iPad/iOS Safari drops auth cookies when window.open'ing a new tab, so on
// mobile navigate in-place via the hash router instead. Mirrors web-bridge.ts isMobilePlatform().
function isMobilePlatform(): boolean {
  return /iPad|iPhone|iPod|Android/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent));
}

/** t/4899 (Design #1): true while the reader's own debate is running. Loading a community debate
 *  in place replaces the global activeDebate, and every in-flight step's createDebateGuard then
 *  discards its output, so we must not load while one runs. The running signal covers a whole run
 *  (between steps too); debateGenerating covers one-off steps outside a leased run. */
function useOwnDebateRunInFlight(): boolean {
  const runningCount = useSyncExternalStore(subscribeRunning, () => runningCountByTool('debate'));
  const generatingOwn = useDebateStore(s => !!s.debateGenerating && !s.communityReadOnly);
  return runningCount > 0 || generatingOwn;
}

function CommunityDebateDetail({ debate, onExport, exportStatus }: {
  debate: CommunityDebate;
  onExport: (format?: string) => void;
  exportStatus: string | null;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeDebate = useDebateStore(s => s.activeDebate);
  const ownRunInFlight = useOwnDebateRunInFlight();

  useEffect(() => {
    if (ownRunInFlight) return; // never replace a running debate; re-runs once it finishes
    let cancelled = false;
    setError(null);
    setLoading(true);
    api.loadCommunityDebateSession(debate.id).then(raw => {
      if (cancelled) return;
      if (raw && typeof raw === 'object' && 'found' in (raw as Record<string, unknown>) && !(raw as Record<string, unknown>).found) {
        setError('Debate not found — it may have been removed.');
        setLoading(false);
        return;
      }
      // t/4899: load community debates in-place (read-only), not as an interstitial
      useDebateStore.getState().loadDebateFromData(raw, { readOnly: true });
      setLoading(false);
    }).catch(err => {
      if (cancelled) return;
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'community-debate-detail',
        level: 'error',
        message: 'Failed to load community debate detail',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setError('Could not load debate.');
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [debate.id, ownRunInFlight]);

  const handleOpenWindow = useCallback(() => {
    // iPad/iOS Safari drops auth cookies when window.open'ing a new tab (t/1520), so on mobile
    // load the popout in this tab instead of a new window. t/843: a full-document load, never a
    // bare `location.hash =` — a fragment navigation fires popstate, WebHistory restores /debate
    // from it, and DEBATE_ROUTE then closes the very debate the reader asked for.
    const hash = `debate-window?id=${encodeURIComponent(debate.id)}&source=community`;
    if (isMobilePlatform()) {
      loadDocument(`${absolutePageAddress('/')}#${hash}`);
    } else {
      window.open(`${absolutePageAddress('/')}#${hash}`, '_blank');
    }
  }, [debate.id]);

  // t/4672 (PI) intent — a tapped community debate lands directly in the debate view, with no
  // interstitial — is met by the in-place render below (t/4899) at every width. t/843: the old
  // auto-navigation to #debate-window on mobile is gone; it is what cleared the selection.

  if (ownRunInFlight && activeDebate?.id !== debate.id) {
    return (
      <div className="debate-detail-summary debate-detail-busy-state" role="status">
        <div className="debate-detail-header">
          <h2 className="debate-detail-title">{debate.title}</h2>
        </div>
        <p className="debate-tab-loading-text">
          Your debate is still running. Opening this community debate here would interrupt it,
          so it will open here when the run finishes.
        </p>
        <button type="button" className="btn btn-secondary" onClick={handleOpenWindow}>
          Open in a new window now
        </button>
      </div>
    );
  }

  if (error) {
    return (
      <div className="debate-detail-summary debate-detail-error-state">
        <div className="debate-detail-header">
          <h2 className="debate-detail-title">{debate.title}</h2>
        </div>
        <p className="debate-tab-error-text">{error}</p>
      </div>
    );
  }

  if (loading || !activeDebate || activeDebate.id !== debate.id) {
    return (
      <div className="debate-detail-summary debate-detail-loading-state">
        <div className="debate-detail-header">
          <h2 className="debate-detail-title">{debate.title}</h2>
        </div>
        {loading && <p className="debate-tab-loading-text">Loading debate...</p>}
      </div>
    );
  }

  const meta = debate.community_metadata;
  return (
    <div className="community-debate-in-place">
      {/* t/1316: attribution moved into Details (shared by/on, access). */}
      {/* t/4899 (Design #2): real export of the loaded read-only debate, never a no-op handler. */}
      <DebateWorkspace onExport={onExport} exportStatus={exportStatus} />
    </div>
  );
}

function CommunityStatsSection({ full }: { full: DebateSession | null }) {
  if (!full) return null;
  const turnCount = full.transcript?.filter(t => t.type === 'statement' || t.type === 'opening').length ?? 0;
  const anNodeCount = full.argument_network?.nodes?.length ?? 0;
  const anEdgeCount = full.argument_network?.edges?.length ?? 0;
  return (
    <div className="debate-detail-section">
      <h3>Statistics</h3>
      <div className="debate-detail-stats">
        <div className="debate-detail-stat">
          <span className="debate-detail-stat-value">{turnCount}</span>
          <span className="debate-detail-stat-label">Turns</span>
        </div>
        {anNodeCount > 0 && (
          <div className="debate-detail-stat">
            <span className="debate-detail-stat-value">{anNodeCount}</span>
            <span className="debate-detail-stat-label">Arguments</span>
          </div>
        )}
        {anEdgeCount > 0 && (
          <div className="debate-detail-stat">
            <span className="debate-detail-stat-value">{anEdgeCount}</span>
            <span className="debate-detail-stat-label">Relations</span>
          </div>
        )}
      </div>
    </div>
  );
}

function CommunitySourceSection({ full }: { full: DebateSession | null }) {
  if (!full?.source_type) return null;
  return (
    <div className="debate-detail-section">
      <h3>Source</h3>
      <div className="debate-detail-meta-row">
        <span className="debate-detail-label">Type:</span>
        <span>{SOURCE_TYPE_LABELS[full.source_type] ?? full.source_type}</span>
      </div>
    </div>
  );
}

export function CommunityConfigSection({ full }: { full: DebateSession | null }) {
  if (!(full && full.audience)) return null;
  return (
    <div className="debate-detail-section">
      <h3>Configuration</h3>
      {full.audience && (
        <div className="debate-detail-meta-row">
          <span className="debate-detail-label">Audience:</span>
          <span>{full.audience.replace(/_/g, ' ')}</span>
        </div>
      )}
    </div>
  );
}

function CommunityInfoSection({ debate }: { debate: CommunityDebate }) {
  if (!debate.community_metadata) return null;
  return (
    <div className="debate-detail-section">
      <h3>Community Info</h3>
      <div className="debate-detail-meta-row">
        <span className="debate-detail-label">Submitted:</span>
        <span>{formatDateLong(debate.community_metadata.submitted_at)}</span>
      </div>
      <div className="debate-detail-meta-row">
        <span className="debate-detail-label">Approved:</span>
        <span>{formatDateLong(debate.community_metadata.approved_at)}</span>
      </div>
    </div>
  );
}

// ── Export Options Dialog ──

const EXPORT_OPTIONS_STORAGE_KEY = 'debate-export-options';

interface ExportOptions {
  includeTaxonomyRefs: boolean;
  includeReasoning: boolean;
}

function loadExportOptions(): ExportOptions {
  try {
    const raw = localStorage.getItem(EXPORT_OPTIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        includeTaxonomyRefs: parsed.includeTaxonomyRefs ?? true,
        includeReasoning: parsed.includeReasoning ?? true,
      };
    }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'debate-tab',
      level: 'warn',
      message: 'Failed to load export options from localStorage',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
  return { includeTaxonomyRefs: true, includeReasoning: true };
}

function ExportOptionsDialog({
  format,
  onCancel,
  onConfirm,
}: {
  format: string;
  onCancel: () => void;
  onConfirm: (options: ExportOptions) => void;
}) {
  const [options, setOptions] = useState<ExportOptions>(loadExportOptions);
  const { dialogRef, titleId } = useDialog({ onCancel }); // t/4901
  const formatLabel = format === 'markdown' ? 'Markdown' : format === 'pdf' ? 'PDF' : format;

  const handleConfirm = () => {
    try {
      localStorage.setItem(EXPORT_OPTIONS_STORAGE_KEY, JSON.stringify(options));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-tab',
        level: 'warn',
        message: 'Failed to save export options to localStorage',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
    onConfirm(options);
  };

  return (
    <div className="dialog-overlay" onClick={onCancel}>
      <div ref={dialogRef} className="dialog" role="dialog" aria-modal aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <h3 id={titleId}>Export {formatLabel} Options</h3>
        <div className="debate-tab-export-options">
          <label className="debate-tab-export-option-label">
            <input
              type="checkbox"
              checked={options.includeTaxonomyRefs}
              onChange={(e) => setOptions(o => ({ ...o, includeTaxonomyRefs: e.target.checked }))}
            />
            <span>Include taxonomy references</span>
          </label>
          {/* eslint-disable-next-line local/no-inline-style -- dynamic: disabled-state cursor/opacity */}
          <label style={{
            display: 'flex', alignItems: 'center', gap: 8,
            cursor: options.includeTaxonomyRefs ? 'pointer' : 'not-allowed',
            opacity: options.includeTaxonomyRefs ? 1 : 0.5,
            paddingLeft: 20,
          }}>
            <input
              type="checkbox"
              checked={options.includeReasoning}
              disabled={!options.includeTaxonomyRefs}
              onChange={(e) => setOptions(o => ({ ...o, includeReasoning: e.target.checked }))}
            />
            <span>Include reasoning (relevance text)</span>
          </label>
        </div>
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" onClick={handleConfirm}>Export</button>
        </div>
      </div>
    </div>
  );
}
