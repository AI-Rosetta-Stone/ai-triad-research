// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2555: moved verbatim from DebateTab.tsx (split by concern; DebateTab.tsx re-exports the public names).

import { askDebateSubmit, hasDebateDiagnostics, diagnosticsNotice } from '../shared/debateSubmit';
import { useState, useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { usePolicySourceName } from '../policy/usePolicySourceName';
import type { CommunityDebate } from '../../hooks/useCommunityStore';
import { useResizablePanel } from '../../hooks/useResizablePanel';
import { useMobileNav } from '../../hooks/useMobileNav';
import { DebateWorkspace } from '../debate-workspace';
import { ExportDropdown } from './ExportDropdown';
import { useDebateBriefExports } from './DebateBriefExports';
import { useFlag } from '../../hooks/useFeatureFlags';
import { useDesktopOrWebAdmin } from '../../hooks/useDesktopOrWebAdmin';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { SearchPreview } from '../edge-browser/SearchPreview';
import { PromptDetailPanel } from '../chat/PromptsPanel';
import type { PromptCatalogEntry } from '../../data/promptCatalog';
import { isFullWidthPanel } from '../shared/ToolbarPaneRenderer';
import { LineageDetailView } from '../shared/LineageDetailView';
import type { DebateSession } from '../../types/debate';
import { ParameterHistoryPanel } from '../analysis/ParameterHistoryPanel';
import { usePreferencesStore } from '../../store/preferencesStore';
import { api, isElectronMode } from '@bridge';
import { HomeExampleBar } from './HomeExampleBar';
import { stripRestorePoint } from '@lib/debate/restorePoint'; // t/2473
import { SummaryShare, DraftShareNote } from './SummaryShare';
import { isCommunityDebate, isAlreadyCommunityError, ALREADY_COMMUNITY_MESSAGE } from '../../lib/isCommunityDebate'; // t/2467
import { CommunityDebateDetail } from './CommunityDebateDetail';
import { PHASE_LABELS, povLabels, formatDateLong, SOURCE_TYPE_LABELS, debateOrigin } from './debateDetailShared';
import { useTopicSeats } from '../../topic/seats';


// Prop-type aliases derived from the hooks/stores so the extracted presentational
// sub-components stay in lockstep with the source types (no cross-boundary imports).
type NavApi = ReturnType<typeof useMobileNav>;
type ResizablePanel = ReturnType<typeof useResizablePanel>;

// Shared prop bag for the right (detail) pane subtree.
export interface DebateRightPaneProps {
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

// ── Right pane (context-dependent) ──

export function DebateRightPane(props: DebateRightPaneProps) {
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
  const speakerLabels = povLabels(useTopicSeats());
  const [showCalibration, setShowCalibration] = useState(false);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  // Brief Export (t/2805, T7) — web-only v1; the menu item signals web-only on desktop.
  const brief = useDebateBriefExports(debate, isElectronMode());
  // Calibration is an admin/power-user tool — show only for admins (t/1036).
  // Desktop (Electron) owners are admin-equivalent; web requires the admin flag.
  // useFlag is a hook — call it unconditionally, never inside the `||` short-circuit
  // (rules-of-hooks, t/2299); a conditional call crashed the debate popup (t/2298).
  const adminFlag = useFlag('permission-admin-features');
  const showAdminControls = useDesktopOrWebAdmin();
  const viewMode = usePreferencesStore(s => s.viewMode);
  const topic = debate.topic.final || debate.topic.refined || debate.topic.original;

  const handleShare = useCallback(async () => {
    const choice = await askDebateSubmit({ title: debate.title, isAdmin: !isElectronMode() && adminFlag, hasDiagnostics: hasDebateDiagnostics(debate) }); // t/3055
    if (!choice) return;
    try {
      setShareStatus('Submitting...');
      const { note, ...options } = choice;
      const { submissionId, diagnostics_status } = await api.submitToCommunity('debate', stripRestorePoint(debate), note, options); // t/2473
      setShareStatus(diagnosticsNotice(diagnostics_status, choice, adminFlag) ?? `Shared! (${submissionId.slice(0, 8)})`);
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
  }, [debate, adminFlag]);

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
            const info = speakerLabels[p] ?? { label: p, color: 'var(--text-muted)' };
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
          <SummaryShare debate={debate} status={shareStatus} onShare={handleShare} />
        )}
        {exportStatus && <span className="debate-detail-export-status">{exportStatus}</span>}
      </div>
      <DraftShareNote debate={debate} />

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
  const policyName = usePolicySourceName(debate.source_ref ?? ''); // t/3325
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
              : policyName}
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
