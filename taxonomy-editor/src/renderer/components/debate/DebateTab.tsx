// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { topicKey } from '../../topic/rememberedState';
import { useFlag } from '../../hooks/useFeatureFlags';
import { askDebateSubmit, hasDebateDiagnostics, diagnosticsNotice } from '../shared/debateSubmit';
import { useHomeNewDebateRequest } from './useHomeNewDebateRequest';
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useShallow } from 'zustand/react/shallow';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useCommunityStore } from '../../hooks/useCommunityStore';
import type { CommunityDebate } from '../../hooks/useCommunityStore';
import { useResizablePanel } from '../../hooks/useResizablePanel';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useMobileNav } from '../../hooks/useMobileNav';
import { useRowBriefExport } from './DebateBriefExports';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import type { PromptCatalogEntry } from '../../data/promptCatalog';
import { PROMPT_CATALOG } from '../../data/promptCatalog';
import type { DebateAudience, SpeakerId } from '../../types/debate';
import { DebateGettingStarted } from './DebateGettingStarted';
import { api, isElectronMode } from '@bridge';
import { trackExport } from '../../lib/analyticsEmitter';

// Condition 1 (t/2305): useBriefTimeoutEvents + toast/dialog removed from DebateTab.
// DebatePopoutWindow already mounts its own useBriefTimeoutEvents — the correct home.
// activeDebateId is never set in table mode (no loadDebate on row click) → events
// would match every debate (guard always falsy), producing orphan toasts here.
import type { SessionRowData } from './debateSessionTypes';
import type { LibraryEditModeAction, LibraryRowEditAction } from '../shared/LibraryListPage.types';
import { buildDebateLibraryConfig, debateSafeTitle } from './debateLibraryConfig';
import { BulkDeleteDialog } from './DebateBulkDeleteDialog';
import './DebateTab.css';
import { stripRestorePoint } from '@lib/debate/restorePoint'; // t/2473
import { isDraftDebate, DRAFT_NOT_SHARED } from '../../lib/draftShare';
import { KeptWorkspace, keptDebateId } from './KeptWorkspace';
import { ToolbarLeftPanel, DebateTableMode, NewDebateDialogHost } from './DebateLibraryPanel';
import type { DebatePrefill } from './DebateLibraryPanel';
import { DebateRightPane } from './DebateDetailPane';
import type { DebateRightPaneProps } from './DebateDetailPane';
import { ExportOptionsDialog } from './DebateExportOptionsDialog';
import { useTopic } from '../../topic/TopicProvider'; // t/2778: an export reads the debate with this document's camps
export { DebateConfigSection } from './DebateDetailPane';
export { CommunityConfigSection } from './CommunityDebateDetail';
type AuthStatus = ReturnType<typeof useAuthStatus>;
type CopyDebateFn = (type: 'chats' | 'debates', communityId: string) => Promise<string>;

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
  const topicContext = useTopic();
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
      const saved = localStorage.getItem(topicKey('debate-custom-order'));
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
    localStorage.setItem(topicKey('debate-custom-order'), JSON.stringify(order));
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
        { ...exportOptions, camps: topicContext },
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
  }, [activeDebate, topicContext]);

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
  // t/3055: the debate submit dialog is this step's own. False: cancelled. A string: toasted in place of the usual success line.
  const isAdminSubmit = useFlag('permission-admin-features');
  const handleRowShare = useCallback(async (session: SessionRowData): Promise<boolean | string> => {
    const full = await api.loadDebateSession(session.id);
    if (isDraftDebate(full as object)) return DRAFT_NOT_SHARED; // t/3811: the list row carries no use, so the loaded debate is checked; nothing is sent
    const choice = await askDebateSubmit({ title: session.title, isAdmin: isAdminSubmit, hasDiagnostics: hasDebateDiagnostics(full) });
    if (!choice) return false;
    const { note, ...options } = choice;
    const result = await api.submitToCommunity('debate', stripRestorePoint(full as object), note, options); // t/2473
    return diagnosticsNotice(result.diagnostics_status, choice, isAdminSubmit) ?? true;
  }, [isAdminSubmit]);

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

  // t/3929: the open debate's workspace is one instance that the two layouts take turns showing, so typed text survives a width change.
  const keptId = keptDebateId({ toolbarPanel, isPhone, listCollapsed, lastOpenedVariant, selectedCommunityDebate, activeDebate });

  return (
    <KeptWorkspace debateId={keptId} onExport={handleExport} exportStatus={exportStatus} onDebateTopic={handleDebateTopic}>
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
    </KeptWorkspace>
  );
}

/** t/878 (Design): crossing a breakpoint never changes what is open. useMobileNav's phone stack
 *  restarts at 'list' whenever the breakpoint enters phone (rotating back to portrait, or a phone
 *  deep link to a My debate), so with a debate open the phone showed the list under the debate's
 *  URL and header. When the phone stack is on 'list' while an item is open, step into it. Back
 *  still works: DEBATE_ROUTE clears the selection and resets the stack in the same pass, so
 *  nothing is open by the time this runs again.
 *  t/3778: the other way too. When the open debate is closed from inside it ('Back to my debates'), the stack goes back
 *  to the list; otherwise the phone showed the empty pane. */
function usePhoneStackFollowsOpenItem(
  nav: ReturnType<typeof useMobileNav>,
  isPhone: boolean,
  variant: 'my' | 'community',
  community: { id: string } | null,
  my: { id: string } | null,
): void {
  const onList = nav.current.view === 'list';
  const { push, reset } = nav;
  const onDebate = nav.current.view === 'debate';
  const view = variant === 'community' ? 'detail' : 'debate';
  const id = (variant === 'community' ? community : my)?.id;
  useEffect(() => {
    if (isPhone && onList && id) push({ view, id });
  }, [isPhone, onList, view, id, push]);
  // Only a debate that was open and is now gone: one still loading has never been open.
  const wasOpen = useRef(my?.id);
  useEffect(() => {
    const closed = wasOpen.current !== undefined && my?.id === undefined;
    wasOpen.current = my?.id;
    if (isPhone && closed && onDebate) reset();
  }, [isPhone, onDebate, my?.id, reset]);
}
