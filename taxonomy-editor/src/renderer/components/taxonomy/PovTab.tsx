// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { tagRegistryFor } from '../../utils/topicTagRegistry';
import { useIsAiTopic } from '../../topic/useIsAiTopic';
import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { filterByPovTag, povTagFilterOptions, type PovTagFilter } from '../../utils/povTagFilter';
import { PovTagFilterSelect } from './PovTagFilterSelect';
import { useWithoutEvidenceFilter } from '../sourceMark/withoutEvidence';
import { PovTagProposalButton } from './PovTagProposalQueue';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { useMobileNav } from '../../hooks/useMobileNav';
import type { Pov, PovNode, PovTaxonomyFile, TabId } from '../../types/taxonomy';
import { PROMPT_CATALOG, type PromptCatalogEntry } from '../../data/promptCatalog';
import { useTopic } from '../../topic/TopicProvider';
import { useTopicOffers } from '../../hooks/useOfferedTools';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useKeyboardNav } from '../../hooks/useKeyboardNav';
import { useResizablePanel, useResizableRightPanel } from '../../hooks/useResizablePanel';
import { NodeTree, getOrderedNodeIds } from './NodeTree';
import type { SortMode } from './NodeTree';
import { computeSha256, DEBATE_TESTED_TIER_LABELS } from './DebateTestedChip';
import type { DebateTestedTier } from '../../bridge/types';
import './PovTab.css';
import { NodeDetail } from './NodeDetail';
import { SupersededBanner } from './SupersededBanner';
import { allNodesById, isSupersededNode, povOfNode } from '../../hooks/useTaxonomyStore/superseded';

/**
 * t/4355: the node to show for `selectedNodeId`. An id opened from history (a citation, a transcript, a URL)
 * may be a superseded node of this POV, held out of `file.nodes`; it is shown read-only with the
 * "Superseded by" banner. Kept outside PovTab to hold the component's complexity budget.
 */
function resolveSelectedNode(file: { nodes: PovNode[] } | null | undefined, id: string | null, pov: Pov): PovNode | null {
  if (!file || !id) return null;
  const live = file.nodes.find(n => n.id === id);
  if (live) return live;
  const state = useTaxonomyStore.getState();
  return povOfNode(state, id) === pov ? allNodesById(state).get(id) ?? null : null;
}
import { TheoryLink } from '../shared/TheoryLink';
import { SituationDetail } from '../debate/SituationDetail';
import { PinnedPanel } from '../shared/PinnedPanel';
import { SearchPreview } from '../edge-browser/SearchPreview';
import { AnalysisPanel } from '../analysis/AnalysisPanel';
import { EdgeDetailPanel } from '../edge-browser/EdgeDetailPanel';
import { PromptDetailPanel } from '../chat/PromptsPanel';
import { FallacyDetailPanel } from '../analysis/FallacyPanel';
import { CruxDetail } from '../debate/CruxesTab';
import { ToolbarPaneRenderer, isFullWidthPanel, PhoneToolClose } from '../shared/ToolbarPaneRenderer';
import { LineageDetailView } from '../shared/LineageDetailView';
import { ExternalEmbed } from '../shared/ExternalEmbed';
import { openPerspectiveProfile } from '../perspectiveProfile/openPerspectiveProfile';
import { PovAboutCard } from './PovAboutCard';
import { POV_TO_SPEAKER } from './SoulDocDialog';
import { SKEPTIC_VARIANTS, type SkepticVariant } from '@lib/electron-shared/perspectiveProfiles';
import { api } from '@bridge';
import { useNodeConflicts } from '../conflict/edit-conflicts';
import { useSyncStatus } from '../../hooks/useSyncStatus';
import { useAutoSelectFirstNode } from './useAutoSelectFirstNode';
import { useEdgeWording } from '../shared/edgeWording';
import { pageAddress } from '../../lib/siteAddress';
import { withClientBuild } from '../../bridge/clientBuild';
import { campFile } from '../../hooks/useTaxonomyStore/campFiles'; // t/2674 PR1

interface PovTabProps {
  pov: Pov;
}

type StepStatus = 'pending' | 'running' | 'ok' | 'error' | 'polling';

interface RecoveryStep {
  label: string;
  status: StepStatus;
  detail: string;
  error?: string;
}

const STEP_LABELS = ['Server health', 'Data availability', 'Authentication', 'Load taxonomy'];
const POLL_INTERVAL = 4000;
const MAX_FAILURES = 3;
const PIPELINE_TIMEOUT_MS = 30_000;
const COLD_START_THRESHOLD_MS = 3_000;

interface PipelineCtx {
  sig: AbortSignal;
  diagLines: string[];
  updateStep: (idx: number, patch: Partial<RecoveryStep>) => void;
  setActiveStep: (idx: number) => void;
  setDiagnostics: (d: string) => void;
  setFailures: (v: number | ((f: number) => number)) => void;
}

async function runHealthStep(ctx: PipelineCtx, setColdStart: (v: boolean) => void): Promise<boolean> {
  ctx.setActiveStep(0);
  ctx.updateStep(0, { status: 'running', detail: 'Checking...' });
  try {
    const healthStart = Date.now();
    const res = await fetch(pageAddress('/health'), { signal: ctx.sig });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const healthMs = Date.now() - healthStart;
    if (healthMs > COLD_START_THRESHOLD_MS) setColdStart(true);
    const data = await res.json() as { status?: string; storage?: { cacheFileCount?: number }; uptime?: number };
    const parts: string[] = [data.status ?? 'ok'];
    if (data.storage?.cacheFileCount != null) parts.push(`${data.storage.cacheFileCount} cached`);
    if (data.uptime) parts.push(`uptime ${Math.round(data.uptime)}s`);
    ctx.updateStep(0, { status: 'ok', detail: parts.join(' · ') });
    ctx.diagLines.push(`health: ${JSON.stringify(data)} (${healthMs}ms)`);
    return true;
  } catch (err) {
    if (ctx.sig.aborted) return false;
    const msg = String((err as Error).message);
    ctx.updateStep(0, { status: 'error', detail: 'Server unreachable', error: msg });
    ctx.diagLines.push(`health: FAILED — ${msg}`);
    ctx.setDiagnostics(ctx.diagLines.join('\n'));
    ctx.setFailures(f => f + 1);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-recovery', level: 'error', message: 'Health check failed', error: { name: 'HealthCheckError', message: msg, stack: (err as Error).stack } });
    return false;
  }
}

async function runDataAvailStep(ctx: PipelineCtx, setColdStart: (v: boolean) => void): Promise<boolean> {
  ctx.setActiveStep(1);
  ctx.updateStep(1, { status: 'running', detail: 'Checking...' });
  try {
    let available = false;
    let pollCount = 0;
    const availStart = Date.now();
    while (!available && !ctx.sig.aborted) {
      const res = await fetch(pageAddress('/api/data/available'), withClientBuild({ signal: ctx.sig }));
      available = await res.json() as boolean;
      if (available) break;
      pollCount++;
      if (pollCount === 1 && Date.now() - availStart > COLD_START_THRESHOLD_MS) setColdStart(true);
      ctx.updateStep(1, { status: 'polling', detail: `Server syncing data from GitHub (poll ${pollCount})...` });
      await new Promise(r => setTimeout(r, POLL_INTERVAL));
    }
    if (ctx.sig.aborted) return false;
    ctx.updateStep(1, { status: 'ok', detail: 'Data available' });
    ctx.diagLines.push(`data-available: true (polls: ${pollCount})`);
    return true;
  } catch (err) {
    if (ctx.sig.aborted) return false;
    const msg = String((err as Error).message);
    ctx.updateStep(1, { status: 'error', detail: 'Cannot verify data', error: msg });
    ctx.diagLines.push(`data-available: FAILED — ${msg}`);
    ctx.setDiagnostics(ctx.diagLines.join('\n'));
    ctx.setFailures(f => f + 1);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-recovery', level: 'error', message: 'Data availability check failed', error: { name: 'DataAvailError', message: msg, stack: (err as Error).stack }});
    return false;
  }
}

async function runAuthStep(ctx: PipelineCtx): Promise<boolean> {
  ctx.setActiveStep(2);
  ctx.updateStep(2, { status: 'running', detail: 'Checking...' });
  try {
    const res = await fetch(pageAddress('/api/auth/me'), withClientBuild({ signal: ctx.sig }));
    const data = await res.json() as { anonymous?: boolean; user?: string; idp?: string };
    const userLabel = data.anonymous ? 'anonymous' : `${data.user} (${data.idp || 'local'})`;
    ctx.updateStep(2, { status: 'ok', detail: userLabel });
    ctx.diagLines.push(`auth: ${JSON.stringify(data)}`);
    return true;
  } catch (err) {
    if (ctx.sig.aborted) return false;
    const msg = String((err as Error).message);
    ctx.updateStep(2, { status: 'error', detail: 'Auth check failed', error: msg });
    ctx.diagLines.push(`auth: FAILED — ${msg}`);
    ctx.setDiagnostics(ctx.diagLines.join('\n'));
    ctx.setFailures(f => f + 1);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-recovery', level: 'error', message: 'Auth check failed', error: { name: 'AuthCheckError', message: msg, stack: (err as Error).stack }});
    return false;
  }
}

async function runLoadStep(ctx: PipelineCtx, pov: string, loadAll: () => Promise<void>): Promise<boolean> {
  ctx.setActiveStep(3);
  ctx.updateStep(3, { status: 'running', detail: `Loading ${pov}...` });
  try {
    await loadAll();
    ctx.updateStep(3, { status: 'ok', detail: 'Loaded' });
    ctx.diagLines.push('loadAll: ok');
    return true;
  } catch (err) {
    if (ctx.sig.aborted) return false;
    const msg = String((err as Error).message);
    ctx.updateStep(3, { status: 'error', detail: 'Load failed', error: msg });
    ctx.diagLines.push(`loadAll: FAILED — ${msg}`);
    ctx.setDiagnostics(ctx.diagLines.join('\n'));
    ctx.setFailures(f => f + 1);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'data-recovery', level: 'error', message: 'Taxonomy load failed', error: { name: 'LoadError', message: msg, stack: (err as Error).stack }});
    return false;
  }
}

async function runPipelineSteps(
  startFrom: number,
  ctx: PipelineCtx,
  setColdStart: (v: boolean) => void,
  pov: string,
  loadAll: () => Promise<void>,
): Promise<boolean> {
  if (startFrom <= 0 && !await runHealthStep(ctx, setColdStart)) return false;
  if (startFrom <= 1 && !await runDataAvailStep(ctx, setColdStart)) return false;
  if (startFrom <= 2 && !await runAuthStep(ctx)) return false;
  return runLoadStep(ctx, pov, loadAll);
}

const STEP_ICONS: Partial<Record<StepStatus, string>> = { ok: '✓', error: '✗', pending: '·' };

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'running' || status === 'polling') return <span className="data-load-retry-spinner" />;
  return <>{STEP_ICONS[status]}</>;
}

interface RecoveryActionsProps {
  timedOut: boolean;
  failedIdx: number;
  steps: RecoveryStep[];
  showCopyDiag: boolean;
  onRetryFrom: (idx: number) => void;
  onCopy: () => void;
}

/** What the user can do once the pipeline has timed out or a step has failed (nothing while it is still loading). */
function RecoveryActions({ timedOut, failedIdx, steps, showCopyDiag, onRetryFrom, onCopy }: RecoveryActionsProps) {
  if (timedOut) {
    return (
      <div className="recovery-actions">
        <div className="data-load-retry-error">
          Server is taking too long. It may be starting up — try again in 30 seconds.
        </div>
        <button className="data-load-retry-btn" onClick={() => onRetryFrom(0)}>
          Retry
        </button>
      </div>
    );
  }
  if (failedIdx < 0) return null;
  return (
    <div className="recovery-actions">
      {steps[failedIdx].error && <div className="data-load-retry-error">{steps[failedIdx].error}</div>}
      <button className="data-load-retry-btn" onClick={() => onRetryFrom(failedIdx)}>
        Retry from {steps[failedIdx].label.toLowerCase()}
      </button>
      <button className="data-load-retry-btn data-load-retry-btn-sm" onClick={() => onRetryFrom(0)}>
        Restart
      </button>
      {showCopyDiag && (
        <button className="data-load-retry-btn data-load-retry-btn-sm" onClick={onCopy}>
          Copy Diagnostics
        </button>
      )}
    </div>
  );
}

function DataRecovery({ pov }: { pov: string }) {
  const { loadAll, loadError } = useTaxonomyStore();
  const [steps, setSteps] = useState<RecoveryStep[]>(
    STEP_LABELS.map(label => ({ label, status: 'pending', detail: '' })),
  );
  const [activeStep, setActiveStep] = useState(0);
  const [failures, setFailures] = useState(0);
  const [diagnostics, setDiagnostics] = useState('');
  const [coldStart, setColdStart] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const startTimeRef = useRef(0);

  const updateStep = useCallback((idx: number, patch: Partial<RecoveryStep>) => {
    setSteps(prev => prev.map((s, i) => i === idx ? { ...s, ...patch } : s));
  }, []);

  const runPipeline = useCallback(async (startFrom = 0) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const sig = ac.signal;
    const diagLines: string[] = [];

    startTimeRef.current = Date.now();
    setElapsed(0);
    setColdStart(false);
    setTimedOut(false);

    const timeoutId = setTimeout(() => {
      setTimedOut(true);
      ac.abort();
      getGlobalRecorder()?.record({ type: 'system.error', component: 'data-recovery', level: 'error', message: `Loading pipeline timed out after ${PIPELINE_TIMEOUT_MS / 1000}s` });
    }, PIPELINE_TIMEOUT_MS);

    // In electron mode, steps 0-2 (health, data availability, auth) use HTTP
    // endpoints that only exist on the deployed server — not on the Vite dev
    // server. Skip straight to loadAll() which uses IPC.
    const isElectronMode = import.meta.env.VITE_TARGET !== 'web';
    if (isElectronMode && startFrom < 3) {
      setSteps(prev => prev.map((s, i) => i < 3 ? { ...s, status: 'ok', detail: 'electron' } : { ...s, status: 'pending', detail: '', error: undefined }));
      startFrom = 3;
    }

    setSteps(prev => prev.map((s, i) => i < startFrom ? s : { ...s, status: 'pending', detail: '', error: undefined }));
    setActiveStep(startFrom);

    const ctx: PipelineCtx = { sig, diagLines, updateStep, setActiveStep, setDiagnostics, setFailures };

    try {
      const allOk = await runPipelineSteps(startFrom, ctx, setColdStart, pov, loadAll);
      if (allOk) {
        setDiagnostics(diagLines.join('\n'));
        setFailures(0);
      }
    } catch (err) {
      if (!sig.aborted) {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'data-recovery', level: 'error', message: 'Recovery pipeline error', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }, [loadAll, pov, updateStep]);

  useEffect(() => {
    if (loadError) {
      setSteps(prev => prev.map((s, i) => i < 3
        ? { ...s, status: 'ok', detail: 'prior attempt' }
        : { ...s, status: 'error', detail: 'Load failed', error: loadError },
      ));
      setActiveStep(3);
      setFailures(1);
      setDiagnostics(`loadAll: FAILED — ${loadError} (prior attempt)`);
      return;
    }
    void runPipeline(0);
    return () => { abortRef.current?.abort(); };
  }, []);

  useEffect(() => {
    if (timedOut) return;
    const id = setInterval(() => {
      if (startTimeRef.current) setElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [timedOut]);

  const failedIdx = steps.findIndex(s => s.status === 'error');
  const completedCount = steps.filter(s => s.status === 'ok').length;
  const showCopyDiag = failures >= MAX_FAILURES;
  const healthy = !timedOut && failedIdx < 0;

  const handleCopyDiagnostics = async () => {
    try {
      const { api } = await import('@bridge');
      await api.clipboardWriteText(`Data Recovery Diagnostics (${pov})\n${new Date().toISOString()}\n\n${diagnostics}`);
    } catch { /* telemetry — silent by design */ }
  };

  return (
    <div className="data-load-retry">
      <div className="data-load-retry-icon">
        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
        </svg>
      </div>
      <div className="data-load-retry-title">Loading Taxonomy Data</div>

      <div className="recovery-steps">
        {steps.map((step, i) => (
          <div key={i} className={`recovery-step recovery-step-${step.status}`}>
            <span className="recovery-step-icon"><StepIcon status={step.status} /></span>
            <span className="recovery-step-label">{step.label}</span>
            <span className="recovery-step-detail">{step.detail}</span>
          </div>
        ))}
      </div>

      {coldStart && healthy && (
        <div className="recovery-cold-start">Server is starting up — this usually takes 15–30 seconds</div>
      )}

      {/* Progress bar */}
      <div className="recovery-progress">
        {/* eslint-disable-next-line local/no-inline-style -- width is a computed percentage of completed steps */}
        <div className="recovery-progress-bar" style={{ width: `${(completedCount / steps.length) * 100}%` }} />
      </div>
      <div className="recovery-progress-text">
        {completedCount} of {steps.length}
        {elapsed >= 5 && healthy && <span className="recovery-elapsed"> · {elapsed}s</span>}
      </div>

      {step2NeedsAuth(steps) && (
        <div className="recovery-auth-inline">
          <a href={pageAddress('/api/auth/fresh-login/github')} className="data-load-retry-btn">Sign in with GitHub</a>
          <a href={pageAddress('/api/auth/fresh-login/google')} className="data-load-retry-btn data-load-retry-btn-sm">Sign in with Google</a>
        </div>
      )}

      <RecoveryActions
        timedOut={timedOut}
        failedIdx={failedIdx}
        steps={steps}
        showCopyDiag={showCopyDiag}
        onRetryFrom={idx => { void runPipeline(idx); }}
        onCopy={() => void handleCopyDiagnostics()}
      />
    </div>
  );
}

function step2NeedsAuth(steps: RecoveryStep[]): boolean {
  return steps[2]?.status === 'ok' && steps[2]?.detail === 'anonymous' && steps[3]?.status === 'error';
}

interface PanelFlagInputs<C> {
  analysisResult: unknown; analysisLoading: boolean; analysisError: unknown;
  relatedNodeId: string | null; selectedEdge: unknown; selectedCrux: C | null;
}

/** Which extra panes are showing, from the store's analysis / related / crux state. */
function panelFlags<C>(i: PanelFlagInputs<C>) {
  const showAnalysisPanel = i.analysisResult !== null || i.analysisLoading || !!i.analysisError;
  const showRelatedPanel = i.relatedNodeId !== null;
  const showEdgeDetail = i.selectedEdge !== null && showRelatedPanel;
  const showCruxPane = i.selectedCrux !== null && !showAnalysisPanel;
  return { showAnalysisPanel, showEdgeDetail, cruxToShow: showCruxPane ? i.selectedCrux : null };
}

function clusterParts<V extends { clusters?: unknown; misfits?: unknown }>(view: V | null | undefined) {
  return { clusterGroups: (view?.clusters ?? null) as NonNullable<V['clusters']> | null, clusterMisfits: (view?.misfits ?? null) as NonNullable<V['misfits']> | null };
}

const shouldShowPinned = (pinnedCount: number, hasToolbarPane: boolean): boolean => pinnedCount > 0 && !hasToolbarPane;

function RelatedDetailPane({ showEdgeDetail, selectToView }: { showEdgeDetail: boolean; selectToView: string }) {
  return (
    <div className="detail-panel">
      {showEdgeDetail ? <EdgeDetailPanel width={0} /> : <div className="detail-panel-empty">{selectToView}</div>}
    </div>
  );
}

function PhoneBackdrop({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <div className={`phone-list-backdrop${open ? ' open' : ''}`} onClick={onClose} />;
}

function containerClassName(isPhone: boolean, hasSelection: boolean, hasToolbarPane: boolean, mobileListOpen: boolean): string {
  return [
    'two-column',
    isPhone && 'phone-mode',
    isPhone && hasSelection && !hasToolbarPane && 'has-selection',
    mobileListOpen && 'phone-list-open',
  ].filter(Boolean).join(' ');
}

function CruxPane({ crux, width, onResize, onClose }: { crux: NonNullable<ReturnType<typeof useTaxonomyStore.getState>['aggregatedCruxes']>[number]; width: number; onResize: React.MouseEventHandler; onClose: () => void }) {
  return (
    <>
      <div className="resize-handle" onMouseDown={onResize} />
      {/* eslint-disable-next-line local/no-inline-style -- width is the user-resized pane3 size from useResizableRightPanel */}
      <div className="pane3-crux-detail pane3-crux-detail-sizing" style={{ width }}>
        <div className="pane3-crux-detail-header">
          <span>Crux Detail</span>
          <button className="pane3-close-btn" onClick={onClose} title="Close">✕</button>
        </div>
        <CruxDetail crux={crux} onDebateClick={() => {}} />
      </div>
    </>
  );
}

function LineageDetailPane({ value, linkUrl, onSelectValue, onOpenLink, onCloseLink }: {
  value: string | null; linkUrl: string | null;
  onSelectValue: (v: string | null) => void; onOpenLink: (u: string | null) => void; onCloseLink: () => void;
}) {
  return (
    <>
      <div className="detail-panel">
        <LineageDetailView value={value} onSelectValue={onSelectValue} onOpenLink={onOpenLink} />
      </div>
      {linkUrl && (
        <>
          <div className="resize-handle" />
          <div className="webview-pane">
            <div className="webview-pane-header">
              <span className="webview-pane-url">{linkUrl}</span>
              <button className="btn btn-ghost btn-sm" onClick={onCloseLink}>&times;</button>
            </div>
            <ExternalEmbed src={linkUrl} onClose={onCloseLink} />
          </div>
        </>
      )}
    </>
  );
}

export function PovTab({ pov }: PovTabProps) {
  const topic = useTopic();
  const offersEdit = useTopicOffers('edit'); // t/2791: a topic without `edit` reads, it does not edit
  // t/2749 (t/2750#7): a topic's personas are served to its Debate and Chat tools only; a topic with neither has none to show, so no control for them.
  const offersDebate = useTopicOffers('debate');
  const offersChat = useTopicOffers('chat');
  const aiTopic = useIsAiTopic(); // t/3509
  const edgeWords = useEdgeWording();
  const {
    selectedNodeId, setSelectedNodeId, pinnedStack, pinAtDepth,
    similarResults, similarLoading, similarError,
    runAnalyzeDistinction, analysisResult, analysisLoading, analysisError, clearAnalysis,
    navigateToSearchRelated,
    attributeFilter, attributeInfo,
    clusterView, clusterLoading, clusterError, runClusterView, clearClusterView,
    relatedNodeId, showRelatedEdges, selectedEdge,
    toolbarPanel, setActiveTab, setToolbarPanel,
    cruxDetailId, showCruxDetail,
  } = useTaxonomyStore();
  const file = useTaxonomyStore((s): PovTaxonomyFile | null =>
    (pov as string) === 'situations' ? s.situations as unknown as PovTaxonomyFile : campFile(s, pov),
  );
  const { aggregatedCruxes } = useTaxonomyStore();
  const selectedCrux = useMemo(
    () => cruxDetailId ? aggregatedCruxes?.find(c => c.id === cruxDetailId) ?? null : null,
    [cruxDetailId, aggregatedCruxes],
  );
  const nodeConflicts = useNodeConflicts();
  const { status: syncStatus } = useSyncStatus();
  const dirty = useTaxonomyStore((s) => s.dirty);

  // Refresh conflict indicators after save (dirty transitions non-zero → 0)
  const prevDirtyRef = useRef(dirty.size);
  useEffect(() => {
    const prev = prevDirtyRef.current;
    const now = dirty.size;
    prevDirtyRef.current = now;
    if (prev > 0 && now === 0 && nodeConflicts.enabled) {
      const t = setTimeout(() => { void nodeConflicts.refresh(); }, 600);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [dirty.size, nodeConflicts.enabled, nodeConflicts.refresh]);

  // Refresh conflict indicators when upstream main advances
  const prevMainUpdated = useRef(syncStatus.main_updated_available);
  useEffect(() => {
    const prev = prevMainUpdated.current;
    prevMainUpdated.current = syncStatus.main_updated_available;
    if (!prev && syncStatus.main_updated_available && nodeConflicts.enabled) {
      void nodeConflicts.refresh();
    }
  }, [syncStatus.main_updated_available, nodeConflicts.enabled, nodeConflicts.refresh]);

  const [sortMode, setSortMode] = useState<SortMode>('label');
  const [dtTierFilter, setDtTierFilter] = useState<DebateTestedTier | 'all'>('all');
  const [dtStaleOnly, setDtStaleOnly] = useState(false);
  // t/3961: POV-tag filter. Options come from the registry; the control hides when this POV has no tags.
  const [tagFilter, setTagFilter] = useState<PovTagFilter>('all');
  const tagFilterOptions = useMemo(() => povTagFilterOptions(pov, tagRegistryFor(topic)), [pov, topic]);
  useEffect(() => { setTagFilter('all'); }, [pov]);
  const [staleNodeIds, setStaleNodeIds] = useState<Set<string>>(new Set());
  const isDtSort = sortMode === 'debate_tested' || sortMode === 'debate_tested_desc';

  useEffect(() => {
    if (!isDtSort || !file) {
      setStaleNodeIds(new Set());
      return;
    }
    let cancelled = false;
    (async () => {
      const stale = new Set<string>();
      for (const node of file.nodes) {
        const rec = node.graph_attributes?.debate_tested;
        if (!rec?.description_hash || !node.description) continue;
        const hash = await computeSha256(node.description);
        if (hash !== rec.description_hash) stale.add(node.id);
      }
      if (!cancelled) setStaleNodeIds(stale);
    })().catch((err) => {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'PovTab',
        level: 'error',
        message: 'Failed to compute stale node hashes',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
    return () => { cancelled = true; };
  }, [isDtSort, file]);

  const toggledNodes = useMemo(() => {
    const tagged = filterByPovTag(file?.nodes ?? [], tagFilter);
    if (!isDtSort || !file) return tagged;
    let nodes = tagged;
    if (dtTierFilter !== 'all') {
      nodes = nodes.filter(n => (n.graph_attributes?.debate_tested?.tier ?? 'untested') === dtTierFilter);
    }
    if (dtStaleOnly) {
      nodes = nodes.filter(n => staleNodeIds.has(n.id));
    }
    return nodes;
  }, [isDtSort, file, tagFilter, dtTierFilter, dtStaleOnly, staleNodeIds]);
  const { shown: filteredNodes, bar: evidenceFilterBar } = useWithoutEvidenceFilter(toggledNodes, pov); // t/3196

  const [listCollapsed, setListCollapsed] = useState(false);
  const [detailCollapsed, setDetailCollapsed] = useState(false);
  const [searchPreviewId, setSearchPreviewId] = useState<string | null>(null);
  const [lineagePreviewValue, setLineagePreviewValue] = useState<string | null>(null);
  const [lineageLinkUrl, setLineageLinkUrl] = useState<string | null>(null);
  useEffect(() => { setLineageLinkUrl(null); }, [lineagePreviewValue]);
  const [selectedPromptEntry, setSelectedPromptEntry] = useState<PromptCatalogEntry | null>(PROMPT_CATALOG[0]);
  const [promptInspectorActive, setPromptInspectorActive] = useState(false);
  const handleSelectPrompt = useCallback((entry: PromptCatalogEntry | null) => setSelectedPromptEntry(entry), []);
  const [selectedFallacyKey, setSelectedFallacyKey] = useState<string | null>(null);
  const handleSelectFallacy = useCallback((key: string | null) => setSelectedFallacyKey(key), []);
  const handleFallacyNodeSelect = useCallback((nodeId: string, nodePov: string) => {
    const tab = nodePov === 'situations' || topic.campByKey(nodePov) ? nodePov : undefined; // a tab id is the camp key (or 'situations')
    if (tab) {
      setActiveTab(tab as any);
      setTimeout(() => setSelectedNodeId(nodeId), 50);
    }
  }, [setActiveTab, setSelectedNodeId]);
  const breakpoint = useBreakpoint();
  const isPhone = breakpoint === 'phone' || breakpoint === 'phone-lg';
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const listPanelRef = useRef<HTMLDivElement>(null);
  const detailPanelRef = useRef<HTMLDivElement>(null);
  const nav = useMobileNav();
  const { width, onMouseDown, onTouchStart } = useResizablePanel();
  const { width: pane3Width, onMouseDown: onPane3Resize } = useResizableRightPanel({
    storageKey: 'taxonomy-editor-analysis-panel-width',
    defaultWidth: 420,
    minWidth: 300,
    maxWidth: 800,
  });
  const { width: edgeDetailWidth, onMouseDown: onEdgeDetailResize } = useResizableRightPanel({
    storageKey: 'taxonomy-editor-edge-detail-width',
    defaultWidth: 480,
    minWidth: 320,
    maxWidth: 700,
  });

  const similarScoresMap = useMemo(() => {
    if (!similarResults || similarResults.length === 0) return null;
    const m = new Map<string, number>();
    for (const r of similarResults) m.set(r.id, r.score);
    return m;
  }, [similarResults]);

  const { clusterGroups, clusterMisfits } = clusterParts(clusterView);

  const orderedIds = useMemo(
    () => (file ? getOrderedNodeIds(filteredNodes, sortMode, similarScoresMap, clusterGroups) : []),
    [file, filteredNodes, sortMode, similarScoresMap, clusterGroups],
  );

  const [visibleIds, setVisibleIds] = useState<string[]>([]);

  // Trigger clustering when sort mode switches to similarity
  useEffect(() => {
    if (sortMode === 'similarity') {
      void runClusterView(pov);
    } else {
      clearClusterView();
    }
  }, [sortMode, pov]);
  useKeyboardNav(visibleIds, selectedNodeId, setSelectedNodeId, toolbarPanel !== null);

  // Sync nav stack with external selectedNodeId changes
  useEffect(() => {
    if (!nav.isActive) return;
    if (selectedNodeId && nav.current.view !== 'detail') {
      nav.push({ view: 'detail', id: selectedNodeId });
    }
  }, [selectedNodeId]);

  // Close phone list overlay when a node is selected
  useEffect(() => {
    if (isPhone && selectedNodeId) setMobileListOpen(false);
  }, [selectedNodeId]);

  // Close crux detail pane when switching nodes
  useEffect(() => {
    if (cruxDetailId) showCruxDetail(null);
  }, [selectedNodeId]);

  // Swipe-right on detail panel → pop back to list
  useEffect(() => {
    if (!nav.isActive || !selectedNodeId) return;
    const el = detailPanelRef.current;
    if (!el) return;
    let sx = 0, sy = 0;
    const onStart = (e: TouchEvent) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; };
    const onEnd = (e: TouchEvent) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = Math.abs(e.changedTouches[0].clientY - sy);
      if (dx > 50 && dy < 30) {
        const entry = nav.pop();
        setSelectedNodeId(entry.view === 'detail' && entry.id ? entry.id : null);
      }
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    return () => { el.removeEventListener('touchstart', onStart); el.removeEventListener('touchend', onEnd); };
  }, [nav.isActive, selectedNodeId, nav.pop, setSelectedNodeId]);

  // Swipe left/right on list view → switch POV tab
  useEffect(() => {
    if (!isPhone || selectedNodeId) return;
    const el = listPanelRef.current;
    if (!el) return;
    const povOrder = topic.campKeys as readonly string[];
    const idx = povOrder.indexOf(pov);
    if (idx < 0) return;
    let sx = 0, sy = 0;
    const onStart = (e: TouchEvent) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; };
    const onEnd = (e: TouchEvent) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = Math.abs(e.changedTouches[0].clientY - sy);
      if (Math.abs(dx) < 50 || dy > 30) return;
      if (dx < -50 && idx < povOrder.length - 1) {
        setActiveTab(povOrder[idx + 1] as TabId);
      } else if (dx > 50 && idx > 0) {
        setActiveTab(povOrder[idx - 1] as TabId);
      }
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    return () => { el.removeEventListener('touchstart', onStart); el.removeEventListener('touchend', onEnd); };
  }, [isPhone, selectedNodeId, pov, setActiveTab]);

  // Swipe-to-dismiss on phone list overlay
  useEffect(() => {
    if (!isPhone || !mobileListOpen) return;
    const el = listPanelRef.current;
    if (!el) return;
    let sx = 0, sy = 0;
    const onStart = (e: TouchEvent) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; };
    const onEnd = (e: TouchEvent) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = Math.abs(e.changedTouches[0].clientY - sy);
      if (dx < -80 && dy < 100) setMobileListOpen(false);
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    return () => { el.removeEventListener('touchstart', onStart); el.removeEventListener('touchend', onEnd); };
  }, [isPhone, mobileListOpen]);

  useAutoSelectFirstNode(pov, orderedIds, selectedNodeId, setSelectedNodeId);

  const selectedNode = resolveSelectedNode(file, selectedNodeId, pov);

  const handlePin = () => {
    if (selectedNode) {
      pinAtDepth(0, {
        type: 'pov',
        pov,
        node: structuredClone(selectedNode),
      });
    }
  };

  const handleSimilarSearch = () => {
    if (selectedNode) {
      navigateToSearchRelated(selectedNode.id);
    }
  };

  const handleRelated = () => {
    if (selectedNode) {
      showRelatedEdges(selectedNode.id);
    }
  };

  const handleAnalyze = (elementB: { label: string; description: string; category: string }) => {
    if (selectedNode) {
      void runAnalyzeDistinction(
        { label: selectedNode.label, description: selectedNode.description, category: selectedNode.category },
        elementB,
      );
    }
  };

  const { showAnalysisPanel, showEdgeDetail, cruxToShow } = panelFlags({ analysisResult, analysisLoading, analysisError, relatedNodeId, selectedEdge, selectedCrux });

  // A promoted panel is active in Pane 1
  const hasToolbarPane = toolbarPanel !== null;

  // Auto-collapse pane 2 when edge detail opens; auto-expand when closed
  // Skip when toolbar=related (edge detail is in pane 2) or when NodeDetail's Related tab is active
  const prevEdgeDetailForCollapse = useRef(false);
  useEffect(() => {
    const was = prevEdgeDetailForCollapse.current;
    prevEdgeDetailForCollapse.current = showEdgeDetail;
    if (toolbarPanel === 'related') return;
    // If relatedNodeId is set but toolbar isn't 'related', NodeDetail's Related tab is handling it
    if (relatedNodeId && !toolbarPanel) return;
    if (showEdgeDetail && !was) setDetailCollapsed(true);
    if (!showEdgeDetail && was) setDetailCollapsed(false);
  }, [showEdgeDetail, toolbarPanel, relatedNodeId]);

  // Grow/shrink window for Analysis panel (child of Similar, still Pane 3)
  const prevShowAnalysis = useRef(false);
  useEffect(() => {
    const wasShowing = prevShowAnalysis.current;
    prevShowAnalysis.current = showAnalysisPanel;
    if (showAnalysisPanel === wasShowing) return;
    const delta = pane3Width + 4;
    void api.isMaximized().then((max) => {
      if (max) return;
      if (showAnalysisPanel) void api.growWindow(delta);
      else void api.shrinkWindow(delta);
    });
  }, [showAnalysisPanel]);

  // Grow/shrink window for Edge Detail panel (only in non-toolbar mode where it's a new Pane 3)
  // Skip when toolbar=related or when NodeDetail's Related tab is handling edges inline
  const prevShowEdgeDetail = useRef(false);
  useEffect(() => {
    const wasShowing = prevShowEdgeDetail.current;
    prevShowEdgeDetail.current = showEdgeDetail;
    if (showEdgeDetail === wasShowing) return;
    if (toolbarPanel === 'related') return;
    if (relatedNodeId && !toolbarPanel) return; // NodeDetail Related tab is active
    const delta = edgeDetailWidth + 4;
    void api.isMaximized().then((max) => {
      if (max) return;
      if (showEdgeDetail) void api.growWindow(delta);
      else void api.shrinkWindow(delta);
    });
  }, [showEdgeDetail, toolbarPanel, relatedNodeId]);

  // Auto-refresh related edges when selection changes while toolbar panel is open
  // Only trigger when the user explicitly opened the toolbar Related panel (not NodeDetail's Related tab)
  useEffect(() => {
    if (toolbarPanel === 'related' && selectedNode) {
      showRelatedEdges(selectedNode.id);
    }
  }, [selectedNodeId]);

  // (Similar search auto-refresh is handled by SearchPanel)

  // Search preview rendered via shared SearchPreview component

  // Lineage detail rendered via shared LineageDetailView component

  if (!file) {
    return <DataRecovery pov={pov} />;
  }

  const renderPane1 = () => {
    if (isFullWidthPanel(toolbarPanel, promptInspectorActive)) {
      return (
        <div className="list-panel list-panel-full">
          {isPhone && <PhoneToolClose />}
          <ToolbarPaneRenderer panel={toolbarPanel} onSelectResult={setSearchPreviewId} onAnalyze={handleAnalyze} onSelectLineageValue={setLineagePreviewValue} onSelectFallacy={handleSelectFallacy} onSelectPrompt={handleSelectPrompt} onInspectorToggle={setPromptInspectorActive} />
        </div>
      );
    }
    if (hasToolbarPane) {
      return (
        // eslint-disable-next-line local/no-inline-style -- width is a user-resized panel size from useResizablePanel
        <div className="list-panel" style={{ width }}>
          {isPhone && <PhoneToolClose />}
          <ToolbarPaneRenderer panel={toolbarPanel} onSelectResult={setSearchPreviewId} onAnalyze={handleAnalyze} onSelectLineageValue={setLineagePreviewValue} onSelectFallacy={handleSelectFallacy} onSelectPrompt={handleSelectPrompt} onInspectorToggle={setPromptInspectorActive} />
        </div>
      );
    }
    if (listCollapsed && !isPhone) {
      return (
        <div className="pane-collapsed pane-collapsed-list" onClick={() => setListCollapsed(false)} title="Expand list">
          <span className="pane-collapsed-label">{pov}</span>
        </div>
      );
    }
    return (
      // eslint-disable-next-line local/no-inline-style -- width is a user-resized panel size from useResizablePanel
      <div className="list-panel" ref={listPanelRef} style={{ width }}>
        <div className="list-panel-header">
          {/* t/2827: the Soul-document control moved into the POV detail header icon row
              (NodeDetail nd-header-meta, right of the soul-doc icon). Title kept for layout. */}
          <div className="list-panel-header-title"></div>
          <div className="list-panel-header-actions">
            {/* t/2813: Search entry point relocated from the nav rail into the Taxonomy panel header. */}
            <button className="btn btn-sm btn-ghost" onClick={() => setToolbarPanel('search')} title="Search taxonomy" aria-label="Search taxonomy">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </button>
            <select className="sort-select" value={sortMode} onChange={(e) => setSortMode(e.target.value as SortMode)} title="Sort nodes">
              <option value="id">Sort: ID</option>
              <option value="label">Sort: Label</option>
              <option value="priority">Sort: Priority</option>
              <option value="similarity">Sort: Similarity</option>
              <option value="debate_tested">Sort: Debate-Tested (least)</option>
              <option value="debate_tested_desc">Sort: Debate-Tested (most)</option>
            </select>
            <PovTagFilterSelect options={tagFilterOptions} value={tagFilter} onChange={setTagFilter} />
            <PovTagProposalButton pov={pov} />
            <button className="pane-collapse-btn" onClick={() => setListCollapsed(true)} title="Collapse">&lsaquo;</button>
          </div>
        </div>
        {isDtSort && (
          <div className="dt-filter-bar">
            <select className="sort-select" value={dtTierFilter} onChange={(e) => setDtTierFilter(e.target.value as DebateTestedTier | 'all')} title="Filter by tier">
              <option value="all">Show: All tiers</option>
              {(Object.keys(DEBATE_TESTED_TIER_LABELS) as DebateTestedTier[]).map(t => (
                <option key={t} value={t}>Show: {DEBATE_TESTED_TIER_LABELS[t]}</option>
              ))}
            </select>
            <label className="dt-stale-toggle" title="Show only nodes whose description changed since last test">
              <input type="checkbox" checked={dtStaleOnly} onChange={(e) => setDtStaleOnly(e.target.checked)} />
              Stale only
            </label>
          </div>
        )}
        {evidenceFilterBar}
        <PovAboutCard pov={pov} />
        <div className="list-panel-items">
          <NodeTree nodes={filteredNodes} selectedNodeId={selectedNodeId} onSelect={(id: string) => { nav.push({ view: 'detail', id }); setSelectedNodeId(id); }} pov={pov} sortMode={sortMode} similarScores={similarScoresMap} clusters={clusterGroups} clusterLoading={clusterLoading} misfits={clusterMisfits} onVisibleIdsChange={setVisibleIds} conflicts={nodeConflicts.conflicts} resolveUrl={syncStatus.pr_url} showDebateTestedChip={isDtSort} />
        </div>
      </div>
    );
  };

  const renderNormalDetail = () => {
    if (detailCollapsed && !isPhone) {
      return (
        <div className="pane-collapsed pane-collapsed-detail" onClick={() => setDetailCollapsed(false)} title="Expand detail">
          <span className="pane-collapsed-label">Detail</span>
        </div>
      );
    }
    return (
      <div className="detail-panel" ref={detailPanelRef} data-cat={selectedNode?.category}>
        {isPhone && selectedNode ? (
          <>
          <div className="phone-detail-header">
            <button className="phone-detail-back" onClick={() => { const entry = nav.pop(); setSelectedNodeId(entry.view === 'detail' && entry.id ? entry.id : null); }} title="Back to list">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
              Back
            </button>
            <div className="phone-detail-header-actions">
              <button className="phone-detail-list-toggle" onClick={() => setMobileListOpen(true)} title="Show node list">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
              </button>
            </div>
          </div>
          {/* t/2153 pattern A: on phone the doc link is its own 44px line under the header, not in the action row */}
          {aiTopic && <div className="theory-link-row theory-link-row-flush"><TheoryLink docPath="research/comp-linguist/analyses/epistemic-infrastructure-framing.md" text="Epistemic infrastructure framing" /></div>}
          </>
        ) : (
          <div className="detail-panel-collapse-row">
            {/* t/2453 (PI, Design): the detail pane has no Collapse button (the open detail is the point of the page); the edge-detail auto-collapse and its 'Expand detail' stub stay. */}
            {aiTopic && <span className="theory-link-row theory-link-row-flush"><TheoryLink docPath="research/comp-linguist/analyses/epistemic-infrastructure-framing.md" text="Epistemic infrastructure framing" /></span>}
          </div>
        )}
        {selectedNode ? (
          <><SupersededBanner node={selectedNode} />
          <NodeDetail pov={pov} node={selectedNode} readOnly={isSupersededNode(selectedNode)} onPin={handlePin} onSimilarSearch={handleSimilarSearch} onRelated={handleRelated} onOpenSoulDoc={!(aiTopic && (offersDebate || offersChat)) ? undefined : (nodeTags) => {
            // t/1384: the Advanced scroll icon opens the shared Perspective profile, on the node's Skeptic variant if it has one.
            const camp = POV_TO_SPEAKER[pov.toLowerCase()];
            if (!camp) return;
            const variant = nodeTags?.find((t): t is SkepticVariant => (SKEPTIC_VARIANTS as readonly string[]).includes(t));
            openPerspectiveProfile({ camp, variant });
          }} conflict={nodeConflicts.conflicts.get(selectedNode.id)} resolveUrl={syncStatus.pr_url} /></>
        ) : (
          <div className="detail-panel-empty">{offersEdit ? 'Select a node to edit' : 'Select a node to read'}</div>
        )}
      </div>
    );
  };

  const renderDetailPane = () => {
    if (toolbarPanel === 'search') {
      return <div className="detail-panel"><SearchPreview searchPreviewId={searchPreviewId} onClear={() => setSearchPreviewId(null)} /></div>;
    }
    if (toolbarPanel === 'related') return <RelatedDetailPane showEdgeDetail={showEdgeDetail} selectToView={edgeWords.selectToView} />;
    if (isFullWidthPanel(toolbarPanel, promptInspectorActive)) return null;
    if (toolbarPanel === 'prompts' && !promptInspectorActive) {
      return <div className="detail-panel"><PromptDetailPanel entry={selectedPromptEntry} /></div>;
    }
    if (toolbarPanel === 'fallacy') {
      return <div className="detail-panel"><FallacyDetailPanel fallacyKey={selectedFallacyKey} onSelectNode={handleFallacyNodeSelect} /></div>;
    }
    if (toolbarPanel === 'lineage') {
      return <LineageDetailPane value={lineagePreviewValue} linkUrl={lineageLinkUrl} onSelectValue={setLineagePreviewValue} onOpenLink={setLineageLinkUrl} onCloseLink={() => setLineageLinkUrl(null)} />;
    }
    return (
      <>
        {renderNormalDetail()}
        {shouldShowPinned(pinnedStack.length, hasToolbarPane) && <PinnedPanel />}
      </>
    );
  };

  const containerClass = containerClassName(isPhone, !!selectedNode, hasToolbarPane, mobileListOpen);

  return (
    <div className={containerClass}>
      {/* Pane 1: Node list OR promoted toolbar panel */}
      {renderPane1()}
      {!isFullWidthPanel(toolbarPanel, promptInspectorActive) && (
        <div className="resize-handle" onMouseDown={onMouseDown} onTouchStart={onTouchStart} />
      )}
      {/* Pane 2: Detail (search preview, lineage, or normal detail) */}
      {renderDetailPane()}
      {showAnalysisPanel && (
        <>
          <div className="resize-handle" onMouseDown={onPane3Resize} />
          <AnalysisPanel width={pane3Width} />
        </>
      )}
      {cruxToShow && <CruxPane crux={cruxToShow} width={pane3Width} onResize={onPane3Resize} onClose={() => showCruxDetail(null)} />}
      {isPhone && <PhoneBackdrop open={mobileListOpen} onClose={() => setMobileListOpen(false)} />}
    </div>
  );
}
