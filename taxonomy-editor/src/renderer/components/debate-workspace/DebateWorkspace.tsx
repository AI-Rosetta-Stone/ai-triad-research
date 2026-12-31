// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { DraftTestHost } from './DraftTestHost';
import { DraftRunGate, WithDraftRunOff } from '../debate/DraftTierGate';
import { useState, useRef, useEffect, useCallback, useMemo, Fragment } from 'react';
import { HowView } from './HowView';
import { api } from '@bridge';
import { useDebateStore } from '../../hooks/useDebateStore';
import { isRunLeaseHeldLocally, getRemoteRunLeaseHolder } from '../../hooks/useDebateStore/shared/debateRunLease';
import { isCompressionDue } from '../../hooks/useDebateStore/shared/compressionTrigger';
import { useLongPressSelectionMenu } from '../../hooks/useLongPressSelectionMenu';
import { useShallow } from 'zustand/react/shallow';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { RetiredDebateModelNotice } from './RetiredDebateModelNotice';
import type { SpeakerId } from '../../types/debate';
import { NeutralEvaluationPanel } from '../analysis/NeutralEvaluationPanel';
import { ParameterHistoryPanel } from '../analysis/ParameterHistoryPanel';
import { computeCoverageMap, computeStrengthWeightedCoverage } from '@lib/debate/coverageTracker';
import type { CoverageMap, StrengthWeightedCoverage } from '@lib/debate/coverageTracker';
import {
  speakerLabel, speakerColor, nodeIdToTab, focusMainWindowNode, countOccurrences, renderedOffsetOf,
  shownTier, lengthTier, copyPromptForGemini,
} from './utils';
import { entrySpeakerLabel, entrySpeakerColor } from './speakerHelpers';
import { GlobalModeControl, TurnCollapseButton } from './GlobalModeControl';
import { useDebateViewModel, isHiddenTranscriptType, type TermsAvailability } from './useDebateViewModel';
import { tierOfView, VIEW_LABEL, type DebateView } from './debateViews';
import { ViewTierContext } from './viewTier';
import { ShowClaimsButton } from './ClaimsInStatement';
import { useCanEditDebate } from './useCanEditDebate';
import { DebateMoreMenu } from './DebateMoreMenu';
import { useDebateSourcesControl, withSourcesItem } from './useDebateSourcesControl';
import { buildMoreItems } from './debateMoreItems';
import { DebateFindBar } from './DebateFindBar';
import { turnLabel } from './glossary/editorLogic';
import { StatementLabel } from './StatementLabel';
import { useDebateFind } from './useDebateFind';
import { usePreferencesStore } from '../../store/preferencesStore';
import type { AdaptivePhase } from './utils';
import { TOAST_DURATION_FEEDBACK } from '../../constants';
import { CommentCreationPopover } from '../chat/CommentCreationPopover';
import type { CommentPopoverState } from '../chat/CommentCreationPopover';
import { CommentSidebar } from '../chat/CommentSidebar';
import { DetailPane } from '../shared/DetailPane';
import { useCommentStore } from '../../hooks/useCommentStore';
import type { DetailTier } from '@lib/debate/comments';
import { UsernamePromptDialog } from '../shared/UsernamePromptDialog';
import { DiagnosticsChatSidebar } from '../debate-diagnostics/chat';
import type { NavigateCommand } from '../debate-diagnostics/chat';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { initDebatePopoutCloseHandler, isDebatePopoutWindow } from '../../hooks/useDebateStore/shared/guards';
import { RemoteDriverOverlay } from './RemoteDriverOverlay';
import { requestExplainForSelection } from './explainRequestBus';
import { useDiagnoseEntry } from './useDiagnoseEntry';
import { DebateHeader } from './DebateHeader';
import { DebateSetupDialog, setupNamingFor } from './DebateSetupDialog';
import { StatementCard, ProbingCard, FactCheckCard, EntryDeleteControls, HighlightedText, PhaseHairline } from './StatementCard';
import { DebateActions } from './DebateActionBar';
import { DebateRunRowForDebate } from './DebateRunRow';
import { CoverageBadge } from './TaxonomyRefs';
import { EXPORT_FORMATS_INLINE } from './ExportMenuButton';
import { useDebateUndo, UNDO_SLOT_ID } from './DebateUndo';
import { useShareToCommunity, shareItemFor, ShareStatus } from './useShareToCommunity';
import { DebatePhaseIndicators } from './DebatePhaseIndicators';
import { StatementProgressIndicator } from './StatementProgressIndicator';
import { ClarificationActions, ClaimsEditor, RefinedTopicEditor, TopicScoreComparison } from './ClarificationPanel';
import { OpeningActions } from './OpeningPanel';
import { ExplorationSummaryCard } from './ExplorationSummaryCard';
import { EmptyState } from '../shared/EmptyState';
import { TranscriptOutline } from './TranscriptOutline';
import { DebateLeadImage, leadImageSourceOf } from './DebateLeadImage';
import { roundTitleMap, type RoundTitlesLike } from './roundTitleMap';
import { RoundHeading, useRoundHeadings } from './RoundHeading';
import { SynthesisTop, useSynthesisTop, type SynthesisTopData } from './SynthesisTop';
import { useFlag } from '../../hooks/useFeatureFlags';
import { GlossaryScope, useGlossaryActions } from './glossary/GlossaryHost';
import { TermsAvailabilityReporter } from './glossary/TermsRowsContext';
import { useHowModel } from './useHowModel';
import { DebateTermsSection } from './glossary/DebateTermsSection';
import { EvidenceContext, evidenceAvailability, useEvidenceState } from './EvidenceContext';
import { EvidencePage } from './EvidencePage';
import { useTopic } from '../../topic/TopicProvider';
import './DebateWorkspace.css';
import './viewTransition.css';
import { scrollWithin } from '../../utils/scrollWithin';

// ── Phase 7: Context menu state ──────────────────────────
interface ContextMenuState {
  x: number;
  y: number;
  selectedText: string;
  entryId: string;
  isPoverStatement: boolean;
  tier: DetailTier;
  startOffset: number;
  endOffset: number;
}

// ── Similar POVs panel ───────────────────────────────────

function DebateSimilarPovPanel({ query, onClose }: { query: string; onClose: () => void }) {
  const topic = useTopic();
  const { semanticResults, getLabelForId } = useTaxonomyStore();
  const [searching, setSearching] = useState(true);
  const isFirstRender = useRef(true);

  // Don't mark done on the initial mount (semanticResults may be stale from a previous search);
  // only react to genuine updates that arrive after this component mounts.
  useEffect(() => {
    if (isFirstRender.current) { isFirstRender.current = false; return; }
    setSearching(false);
  }, [semanticResults]);

  const rows = semanticResults.filter(r => r.score >= 0.4).slice(0, 20);
  const truncatedQuery = query.length > 70 ? query.slice(0, 67) + '…' : query;

  return (
    <div className="debate-similar-pov-panel">
      <div className="debate-similar-pov-header">
        <span className="debate-similar-pov-title">Similar Perspectives</span>
        <span className="debate-similar-pov-query" title={query}>&ldquo;{truncatedQuery}&rdquo;</span>
        <button className="debate-find-close" onClick={onClose} title="Close">×</button>
      </div>
      {searching ? (
        <div className="debate-similar-pov-status">Searching…</div>
      ) : rows.length === 0 ? (
        <div className="debate-similar-pov-status">No similar perspectives found.</div>
      ) : (
        <div className="debate-similar-pov-rows">
          {rows.map(r => {
            const label = getLabelForId(r.id);
            const { colorVar } = nodeIdToTab(r.id, topic);
            return (
              <button
                key={r.id}
                className="debate-similar-pov-row"
                onClick={() => focusMainWindowNode(r.id)}
                title={label}
              >
                <span className="debate-similar-pov-score">{Math.round(r.score * 100)}%</span>
                <span className="debate-similar-pov-id" style={{ color: colorVar }}>{r.id}</span>
                <span className="debate-similar-pov-label">{label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Context menu ─────────────────────────────────────────

/** Custom context menu for debate text selection */
function DebateContextMenu({
  menu,
  onClose,
  onSimilarPovSearch,
  onComment,
  onGeminiFallback,
}: {
  menu: ContextMenuState;
  onClose: () => void;
  onSimilarPovSearch: (query: string) => void;
  onComment: () => void;
  onGeminiFallback: (prompt: string) => void;
}) {
  const { factCheckSelection, debateGenerating } = useDebateStore(
    useShallow(s => ({ factCheckSelection: s.factCheckSelection, debateGenerating: s.debateGenerating }))
  );
  // t/1231: Fact check adds an entry and Add Comment writes the comments file; neither is offered in a read-only (community) session.
  const canEdit = useCanEditDebate();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [onClose]);

  const handleCopy = () => {
    void api.clipboardWriteText(menu.selectedText);
    onClose();
  };

  const handleSearchGoogle = () => {
    const query = encodeURIComponent(menu.selectedText.slice(0, 200));
    void api.openExternal(`https://www.google.com/search?q=${query}`);
    onClose();
  };

  const handleSimilarPovs = () => {
    onSimilarPovSearch(menu.selectedText);
    onClose();
  };

  const handleFactCheck = async () => {
    onClose();
    await factCheckSelection(menu.selectedText, menu.entryId);
  };

  const truncatedText = menu.selectedText.length > 40
    ? menu.selectedText.slice(0, 37) + '...'
    : menu.selectedText;

  return (
    <div
      ref={menuRef}
      className="debate-context-menu"
      style={{ left: menu.x, top: menu.y }}
    >
      <button className="debate-context-menu-item" onClick={handleCopy}>
        Copy
      </button>
      <button className="debate-context-menu-item" onClick={handleSearchGoogle}>
        Search Google for &lsquo;{truncatedText}&rsquo;
      </button>
      <button className="debate-context-menu-item" onClick={handleSimilarPovs}>
        Similar Perspectives for &lsquo;{truncatedText}&rsquo;
      </button>
      <button className="debate-context-menu-item" onClick={() => {
        // t/4514: open the same inline in-app panel the card's "Explain" button uses, scoped to
        // this selection, via the entry's registered handler. No handler registered (panel not
        // mounted for this entry) falls back to the same copy-confirm-open flow as ExplainPanel's
        // "Copy prompt & open Gemini" button (t/4645) — via onGeminiFallback, which outlives this
        // menu (it closes immediately below) so the confirmation can still render.
        if (!requestExplainForSelection(menu.entryId, menu.selectedText)) {
          onGeminiFallback(`EXPLAIN: ${menu.selectedText}`);
        }
        onClose();
      }}>
        Explain&hellip;
      </button>
      {canEdit && menu.isPoverStatement && (
        <button
          className="debate-context-menu-item debate-context-menu-fact-check"
          onClick={handleFactCheck}
          disabled={!!debateGenerating}
        >
          Fact check
        </button>
      )}
      {canEdit && menu.entryId && (
        <button className="debate-context-menu-item" onClick={onComment}>
          Add Comment
        </button>
      )}
    </div>
  );
}

// ── Extracted render regions (ADR-007 verbatim line-slice, t/1876) ───────
// The blocks below were lifted verbatim out of DebateWorkspace's render tree to
// drop its cyclomatic complexity; each guard is preserved exactly (moved inside
// the region where that removes a parent decision point). No behavioral change.

type DWStore = ReturnType<typeof useDebateStore.getState>;
type CommentStoreState = ReturnType<typeof useCommentStore.getState>;
type ActiveDebateSession = NonNullable<DWStore['activeDebate']>;
type ActiveTranscriptEntry = ActiveDebateSession['transcript'][number];

function DebateToolbar({
  activeDebate, isExploration, onShowSetup, setupLabel = 'Setup',
  commentSidebarOpen, toggleCommentSidebar, commentsFile,
  exportStatus, onExport, diagnosticsEnabled, toggleDiagnostics,
  defaultTier, setDefaultTier, headerVariant = false, onOpenFind, showViewControl = true, textTier = 'brief',
}: {
  activeDebate: ActiveDebateSession;
  isExploration: boolean;
  onShowSetup?: () => void;
  setupLabel?: string;
  commentSidebarOpen: boolean;
  toggleCommentSidebar: () => void;
  commentsFile: CommentStoreState['commentsFile'];
  exportStatus?: string | null;
  onExport?: (format: string) => void;
  diagnosticsEnabled: boolean;
  toggleDiagnostics: () => void;
  defaultTier: DWStore['defaultDisplayTier'];
  setDefaultTier: DWStore['setDefaultDisplayTier'];
  /** t/1322: More > Find in debate. */
  onOpenFind?: () => void;
  /** t/1768: the Statement / Why / How control is per statement, so the Report has none. */
  showViewControl?: boolean;
  /** The text length the current view sets (Brief view: brief, Transcript view: detailed). */
  textTier?: 'brief' | 'detailed';
  // When true, renders as the action cluster inside the redesigned header's Band 1
  // (t/2293): the standalone title span is dropped (the header h2 carries the topic)
  // and the frozen `.debate-toolbar` bar chrome is neutralized via `.debate-hdr-actions`.
  headerVariant?: boolean;
}) {
  // t/1195: what More holds is decided in debateMoreItems.ts (Design t/1195#2/#3).
  const advanced = usePreferencesStore(s => s.viewMode) === 'advanced';
  // t/1316: Export and Share live in More; the share progress and result show beside the More button.
  const glossaryActions = useGlossaryActions();
  const shareController = useShareToCommunity(activeDebate as unknown as { id: string; topic: string; transcript: unknown[] });
  const sourcesControl = useDebateSourcesControl(activeDebate as never);
  const debateUndo = useDebateUndo(); // t/2472: the delete-undo toast, Restore original and its confirmation
  const moreItems = withSourcesItem(buildMoreItems({
    advanced, setupLabel, onShowSetup, comments: commentsFile?.comments?.length ?? 0,
    commentSidebarOpen, toggleCommentSidebar, diagnosticsEnabled, toggleDiagnostics,
    exportFormats: EXPORT_FORMATS_INLINE, onExport, share: shareItemFor(activeDebate, shareController), onOpenFind, restoreOriginal: debateUndo.restoreItem,
    // t/1768: Manage terms moved here from the header; same admin-only rule as before.
    manageTerms: glossaryActions?.isAdmin ? { count: glossaryActions.count, onSelect: glossaryActions.openTerms } : undefined,
  }), sourcesControl.moreItem);
  return (
    <div className={`debate-toolbar${headerVariant ? ' debate-hdr-actions' : ''}`}>
      {!headerVariant && (
        <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)', userSelect: 'all', marginRight: 8, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 300 }} title={`${activeDebate.title} — ${activeDebate.id}`}>
          {activeDebate.title || activeDebate.id.slice(0, 12)}
        </span>
      )}
      {isExploration && (
        <span className="debate-exploration-badge" title="Exploration run — quick discovery with a cheap model">
          Exploration
        </span>
      )}
      {exportStatus && (
        <span className="debate-toolbar-status">{exportStatus}</span>
      )}
      {showViewControl && <GlobalModeControl defaultTier={defaultTier} setDefaultTier={setDefaultTier} textTier={textTier} />}
      <ShareStatus controller={shareController} />
      {sourcesControl.button}
      <DebateMoreMenu items={moreItems} />
      {sourcesControl.panel}
      {debateUndo.node}
    </div>
  );
}

function DebatePhaseHeader({ activeDebate, isDebatePhase }: {
  activeDebate: ActiveDebateSession;
  isDebatePhase: boolean;
}) {
  return (
    <>
      <DebatePhaseIndicators activeDebate={activeDebate} isDebatePhase={isDebatePhase} />

      {/* Refined topic editor + score comparison (hidden once debate has substantive entries) */}
      {activeDebate.topic.refined && (activeDebate.phase === 'setup' || activeDebate.phase === 'clarification' || activeDebate.phase === 'edit-claims') && !activeDebate.transcript.some(e => e.type === 'opening' || e.type === 'statement') && (
        <>
          <RefinedTopicEditor />
          <TopicScoreComparison />
        </>
      )}
    </>
  );
}

/** Phase-transition hairline for a transcript position, or null. Extracted verbatim (t/1876). */
function computeTranscriptHairline(entry: ActiveTranscriptEntry, idx: number, transcript: ActiveTranscriptEntry[]): React.ReactNode {
  // t/2711 (Design): each part heading appears once, at its first entry, never again after a user intervention or a fact check between turns.
  const type = entry.type as string;
  const firstOf = (match: (t: string) => boolean) => transcript.findIndex((e) => match(e.type as string)) === idx;
  if (type === 'opening' && firstOf((t) => t === 'opening')) {
    return <PhaseHairline key={`hairline-opening-${idx}`} label="Opening statements" />;
  }
  if ((type === 'statement' || type === 'cross_respond') && firstOf((t) => t === 'statement' || t === 'cross_respond')) {
    return <PhaseHairline key={`hairline-debate-${idx}`} label="Cross examination" />;
  }
  if ((type === 'synthesis' || type === 'concluding') && firstOf((t) => t === 'synthesis' || t === 'concluding')) {
    return <PhaseHairline key={`hairline-synthesis-${idx}`} label="Synthesis" />;
  }
  return null;
}

/** How an unfinished opening's card reads. A stopped one (t/3774) has nothing moving and nothing saying it is still being written. */
function openingSlotLook(status: string): { isError: boolean; isStopped: boolean; typeLabel: string; cardClass: string } {
  const isError = status === 'error';
  const isStopped = status === 'stopped';
  const labels: Record<string, string> = { generating: 'thinking…', retrying: 'retrying…', stopped: 'stopped' };
  const cardClass = `debate-statement${isStopped ? '' : ' debate-generating'}${isError ? ' debate-slot-error' : ''}`;
  return { isError, isStopped, typeLabel: labels[status] ?? 'failed', cardClass };
}

function TranscriptEntryRow({
  entry, idx, activeDebate, findOffsets, findQuery, findCurrentIndex,
  diagnosticsEnabled, selectedDiagEntry, roundHeading,
}: {
  roundHeading?: string;
  entry: ActiveTranscriptEntry;
  idx: number;
  activeDebate: ActiveDebateSession;
  findOffsets: Map<string, number>;
  findQuery: string;
  findCurrentIndex: number;
  diagnosticsEnabled: boolean;
  selectedDiagEntry: DWStore['selectedDiagEntry'];
}) {
  // t/4642: same diagnose-and-focus behavior as StatementCard's Diagnose button — clicking
  // a row while diagnostics is already on must also bring the open tab/window to the front,
  // not just broadcast the selection.
  const { diagnose, notice } = useDiagnoseEntry();
  const matchOffset = findOffsets.get(entry.id) ?? 0;
  // Statement ID — stable human-readable label for this transcript position.
  // Matches ClaimExtractionTrace.round (transcript index + 1) so cross-panel
  // references line up (e.g. Extraction Timeline "S12" == this card's "S12").
  const statementId = turnLabel(idx);
  // Skip the clarification transcript card (the interactive ClarificationActions panel
  // below the transcript already shows the questions as clickable pills) and system
  // housekeeping turns (phase transitions, adaptive termination notes, provider-level
  // retry bookkeeping — not meaningful to someone reading the debate; t/4749).
  if (isHiddenTranscriptType(entry.type)) return null;

  const hairline = computeTranscriptHairline(entry, idx, activeDebate.transcript);

  // Slot-first opening lifecycle (t/2907): a 'generating'/'retrying'/'error' opening
  // slot renders its state INLINE on the speaker's own card (content is empty until
  // 'done'), so one card cycles through the states instead of spawning new panels +
  // system retry toasts. 'done' and legacy openings (no status) fall through to the
  // normal StatementCard below.
  if (entry.type === 'opening' && entry.status && entry.status !== 'done') {
    const { isError, isStopped, typeLabel, cardClass } = openingSlotLook(entry.status);
    return (
      <Fragment>
        {hairline}
        <div id={`debate-entry-${entry.id}`} className="debate-entry-wrapper">
          <div className={cardClass}>
            <div className="debate-statement-header">
              <StatementLabel label={statementId} anchor={`stmt-${statementId}`} />
              <span className="debate-statement-speaker" style={{ color: entrySpeakerColor(entry) || undefined }}>
                {entrySpeakerLabel(entry)}
              </span>
              <span className="debate-statement-type">{typeLabel}</span>
            </div>
            {isError ? (
              <div className="debate-slot-error-message">
                {entry.errorMessage ?? 'Opening statement failed.'}
              </div>
            ) : !isStopped && (
              <>
                <StatementProgressIndicator />
                {entry.errorMessage && <div className="debate-slot-retry-note">{entry.errorMessage}</div>}
              </>
            )}
          </div>
        </div>
      </Fragment>
    );
  }

  const isStatement = entry.type !== 'probing' && entry.type !== 'fact-check';
  const card = entry.type === 'probing'
    ? <ProbingCard key={entry.id} entry={entry} statementId={statementId} />
    : entry.type === 'fact-check'
    ? <FactCheckCard key={entry.id} entry={entry} statementId={statementId} findQuery={findQuery} matchOffset={matchOffset} findCurrentIndex={findCurrentIndex} />
    : <StatementCard key={entry.id} entry={entry} statementId={statementId} findQuery={findQuery} matchOffset={matchOffset} findCurrentIndex={findCurrentIndex} entryIndex={idx} totalEntries={activeDebate.transcript.length} />;
  return (
    <Fragment>
      {hairline}
      <RoundHeading entryId={entry.id} text={roundHeading} />
      <div
        id={`debate-entry-${entry.id}`}
        className={`debate-entry-wrapper${diagnosticsEnabled && selectedDiagEntry === entry.id ? ' diag-selected' : ''}`}
        onClick={diagnosticsEnabled ? () => diagnose(entry.id) : undefined}
      >
        {card}
        {!isStatement && <EntryDeleteControls entry={entry} totalEntries={activeDebate.transcript.length} entryIndex={idx} />}
      </div>
      {notice}
    </Fragment>
  );
}

function DebateTranscriptColumn({
  activeDebate, debateGenerating, findOffsets, findQuery, findCurrentIndex,
  diagnosticsEnabled, selectedDiagEntry, transcriptEndRef, synthesisEntryId, view, roundHeadings,
}: {
  roundHeadings: ReadonlyMap<string, string>;
  synthesisEntryId: string | null;
  view: DebateView;
  activeDebate: ActiveDebateSession;
  debateGenerating: DWStore['debateGenerating'];
  findOffsets: Map<string, number>;
  findQuery: string;
  findCurrentIndex: number;
  diagnosticsEnabled: boolean;
  selectedDiagEntry: DWStore['selectedDiagEntry'];
  transcriptEndRef: React.RefObject<HTMLDivElement | null>;
}) {
  return (
    <>
      {/* Transcript */}
      <div className="debate-transcript-column">
      {activeDebate.transcript.length > 0 && (
        <div className="debate-transcript-head">
          <h3 id="debate-transcript-heading" tabIndex={-1} className="debate-transcript-title">{VIEW_LABEL[view]}</h3>
          <TurnCollapseButton debateId={activeDebate.id} transcript={activeDebate.transcript} />
          {(view === 'brief' || view === 'transcript') && <ShowClaimsButton view={view} transcript={activeDebate.transcript} />}
        </div>
      )}
      {activeDebate.transcript.length === 0 && !debateGenerating && (
        <EmptyState
          headline="The debate is ready to begin"
          direction="Clarification questions will appear here."
        />
      )}
      {activeDebate.transcript.map((entry, idx) => entry.id === synthesisEntryId ? null : (
        // t/1768: the synthesis is the Report view; Brief and Transcript hold the statements only.
        <TranscriptEntryRow
          key={entry.id}
          entry={entry}
          idx={idx}
          activeDebate={activeDebate}
          findOffsets={findOffsets}
          findQuery={findQuery}
          findCurrentIndex={findCurrentIndex}
          diagnosticsEnabled={diagnosticsEnabled}
          selectedDiagEntry={selectedDiagEntry}
          roundHeading={roundHeadings.get(entry.id)}
        />
      ))}
      </div>
      {/* Global "thinking" card for generation WITHOUT its own slot (clarification,
          synthesis, cross-respond statements). During opening generation the speaker
          has an active opening slot that renders its own inline spinner (t/2907), so
          suppress this one then — otherwise it double-cards. */}
      {debateGenerating && !activeDebate.transcript.some(
        e => e.type === 'opening' && e.speaker === debateGenerating && e.status && e.status !== 'done',
      ) && (
        <div className="debate-statement debate-generating">
          <div className="debate-statement-header">
            <span className="debate-statement-speaker" style={{ color: speakerColor(debateGenerating) || undefined }}>
              {speakerLabel(debateGenerating)}
            </span>
            <span className="debate-statement-type">thinking...</span>
          </div>
          <StatementProgressIndicator />
        </div>
      )}
      <div ref={transcriptEndRef} />
    </>
  );
}

function PhaseActionBar({
  showRemoteOverlay, activeDebate, isClarificationPhase, isEditClaimsPhase, isOpeningPhase, isDebatePhase, isExplorationClosed,
  showParamHistory, setShowParamHistory, showEvaluation, setShowEvaluation, onExport,
}: {
  showRemoteOverlay: boolean;
  activeDebate: ActiveDebateSession;
  isClarificationPhase: boolean;
  isEditClaimsPhase: boolean;
  isOpeningPhase: boolean;
  isDebatePhase: boolean;
  isExplorationClosed: boolean;
  showParamHistory: boolean;
  setShowParamHistory: React.Dispatch<React.SetStateAction<boolean>>;
  showEvaluation: boolean;
  setShowEvaluation: React.Dispatch<React.SetStateAction<boolean>>;
  onExport?: (format: string) => void;
}) {
  // Phase-aware action bar (fixed at bottom) — hidden when popout is driving
  if (showRemoteOverlay) return null;
  return (
    <>
      {isClarificationPhase && !activeDebate.transcript.some(e => e.type === 'opening' || e.type === 'statement') && <ClarificationActions />}
      {isEditClaimsPhase && <ClaimsEditor />}
      {isOpeningPhase && <OpeningActions />}
      {isDebatePhase && !isExplorationClosed && <DebateActions showParamHistory={showParamHistory} setShowParamHistory={setShowParamHistory} showEvaluation={showEvaluation} setShowEvaluation={setShowEvaluation} onExport={onExport} />}
    </>
  );
}

function NeutralEvalSlot({ showEvaluation, activeDebate, onClose }: { showEvaluation: boolean; activeDebate: ActiveDebateSession; onClose: () => void }) {
  if (!showEvaluation || !activeDebate.neutral_evaluations || activeDebate.neutral_evaluations.length === 0) return null;
  return (
    <NeutralEvaluationPanel
      evaluations={activeDebate.neutral_evaluations}
      speakerMapping={activeDebate.neutral_speaker_mapping}
      onClose={onClose}
    />
  );
}

// Evaluation + parameter-history panels live inside the transcript's scroll column
// (t/3843) — rendering them as siblings of .debate-scroll-content let their content
// outgrow the fixed-height .debate-workspace and clip against its overflow:hidden,
// while squeezing the transcript's own scroll area toward zero height.
function DebateScrollPanels({
  activeDebate, showEvaluation, setShowEvaluation, showParamHistory, setShowParamHistory,
}: {
  activeDebate: ActiveDebateSession;
  showEvaluation: boolean;
  setShowEvaluation: React.Dispatch<React.SetStateAction<boolean>>;
  showParamHistory: boolean;
  setShowParamHistory: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  return (
    <>
      {/* Neutral evaluation panel — toggled via Evaluation button */}
      <NeutralEvalSlot
        showEvaluation={showEvaluation}
        activeDebate={activeDebate}
        onClose={() => setShowEvaluation(false)}
      />

      {/* Parameter calibration history */}
      {showParamHistory && (
        <ParameterHistoryPanel onClose={() => setShowParamHistory(false)} />
      )}
    </>
  );
}

function DebateActionRegion({
  activeDebate, isExplorationClosed, explorationSummary,
  showRemoteOverlay, isClarificationPhase, isEditClaimsPhase, isOpeningPhase, isDebatePhase,
  showParamHistory, setShowParamHistory, showEvaluation, setShowEvaluation, onExport,
}: {
  activeDebate: ActiveDebateSession;
  isExplorationClosed: boolean;
  explorationSummary: DWStore['explorationSummary'];
  showRemoteOverlay: boolean;
  isClarificationPhase: boolean;
  isEditClaimsPhase: boolean;
  isOpeningPhase: boolean;
  isDebatePhase: boolean;
  showParamHistory: boolean;
  setShowParamHistory: React.Dispatch<React.SetStateAction<boolean>>;
  showEvaluation: boolean;
  setShowEvaluation: React.Dispatch<React.SetStateAction<boolean>>;
  onExport?: (format: string) => void;
}) {
  return (
    <>
      {/* Exploration summary card — shown when exploration debate closes */}
      {isExplorationClosed && explorationSummary && <ExplorationSummaryCard />}

      <DebateRunRowForDebate debateId={activeDebate.id} />

      <PhaseActionBar
        showRemoteOverlay={showRemoteOverlay}
        activeDebate={activeDebate}
        isClarificationPhase={isClarificationPhase}
        isEditClaimsPhase={isEditClaimsPhase}
        isOpeningPhase={isOpeningPhase}
        isDebatePhase={isDebatePhase}
        isExplorationClosed={isExplorationClosed}
        showParamHistory={showParamHistory}
        setShowParamHistory={setShowParamHistory}
        showEvaluation={showEvaluation}
        setShowEvaluation={setShowEvaluation}
        onExport={onExport}
      />
    </>
  );
}

function DebateModals({
  contextMenu, setContextMenu, commentPopover, setCommentPopover,
  onSimilarPovSearch, commentSidebarOpen, commentsFile, geminiToast, onGeminiFallback,
}: {
  contextMenu: ContextMenuState | null;
  setContextMenu: React.Dispatch<React.SetStateAction<ContextMenuState | null>>;
  commentPopover: CommentPopoverState | null;
  setCommentPopover: React.Dispatch<React.SetStateAction<CommentPopoverState | null>>;
  onSimilarPovSearch: (query: string) => void;
  commentSidebarOpen: boolean;
  commentsFile: CommentStoreState['commentsFile'];
  geminiToast: string | null;
  onGeminiFallback: (prompt: string) => void;
}) {
  return (
    <>
      {/* Phase 7: Context menu */}
      {contextMenu && (
        <DebateContextMenu
          menu={contextMenu}
          onClose={() => setContextMenu(null)}
          onSimilarPovSearch={onSimilarPovSearch}
          onGeminiFallback={onGeminiFallback}
          onComment={() => {
            setCommentPopover({
              x: contextMenu.x,
              y: contextMenu.y,
              selectedText: contextMenu.selectedText,
              entryId: contextMenu.entryId,
              tier: contextMenu.tier,
              startOffset: contextMenu.startOffset,
              endOffset: contextMenu.endOffset,
            });
            setContextMenu(null);
          }}
        />
      )}

      {/* t/4645: visible confirmation for the right-click "Explain…" Gemini fallback — the
          context menu above closes immediately on click, so this lives in DebateModals (which
          stays mounted) rather than in the menu itself, mirroring ExplainPanel's confirmation.
          The region itself stays mounted always (only its text and visible styling toggle) —
          NVDA/JAWS often don't announce text in a live region that's inserted already filled. */}
      <div
        className={geminiToast ? 'debate-gemini-fallback-toast' : 'sr-only'}
        role="status"
        data-testid="gemini-fallback-status"
        aria-live="polite"
      >
        {geminiToast}
      </div>

      {/* Comment creation popover */}
      {commentPopover && (
        <CommentCreationPopover
          popover={commentPopover}
          onClose={() => setCommentPopover(null)}
        />
      )}

      {/* Comment sidebar */}
      {commentSidebarOpen && commentsFile && (
        <CommentSidebar />
      )}

      {/* Username prompt dialog (mounted once for all comment flows) */}
      <UsernamePromptDialog />
    </>
  );
}

function DebateSideRail({
  debateChatOpen, setDebateChatOpen, activeDebate, onChatNavigate, selectedRef, setSelectedRef,
}: {
  debateChatOpen: boolean;
  setDebateChatOpen: React.Dispatch<React.SetStateAction<boolean>>;
  activeDebate: ActiveDebateSession;
  onChatNavigate: (cmd: NavigateCommand) => void;
  selectedRef: DWStore['selectedRef'];
  setSelectedRef: DWStore['setSelectedRef'];
}) {
  return (
    <>
      {/* Debate Chat FAB — bottom-right floating button. */}
      <button
        className={`debate-chat-fab${debateChatOpen ? ' active' : ''}`}
        onClick={() => setDebateChatOpen(v => !v)}
        title={debateChatOpen ? 'Hide Debate Chat' : 'Open Debate Chat — ask questions about the debate'}
        aria-label="Debate Chat"
      >
        {debateChatOpen ? '✕' : '💬'}
      </button>
      {/* Debate Chat sidebar — outside workspace column, inside row */}
      {debateChatOpen && (
        <DiagnosticsChatSidebar
          debate={activeDebate}
          selectedEntry={null}
          currentTab="transcript"
          onNavigate={onChatNavigate}
          embedded
          onClose={() => setDebateChatOpen(false)}
        />
      )}
      {/* Reference detail pane — opens when a transcript ID-ref link is selected (t/1776) */}
      {selectedRef && (
        <DetailPane
          className="debate-detail-pane"
          selectedRef={selectedRef}
          onSelectRef={setSelectedRef}
          onClose={() => setSelectedRef(null)}
        />
      )}
    </>
  );
}

// ── Extracted effect / memo hooks (ADR-007, t/1876) ──────────────────────
// Side-effect and derived-state logic lifted verbatim out of DebateWorkspace.
// Purely a relocation — the effects, memos, and their dependency arrays are
// unchanged, which is what drops the parent's cyclomatic count (each `?.` in a
// dependency array is a decision point in whichever function owns it).

function useDebateWorkspaceEffects({
  activeDebate, setDiagPopoutOpen, extractExplorationSummary,
  loadDebateComments, unloadComments, saveDebate, debateGenerating, compressOldTranscript,
  communityReadOnly,
}: {
  activeDebate: DWStore['activeDebate'];
  setDiagPopoutOpen: DWStore['setDiagPopoutOpen'];
  extractExplorationSummary: DWStore['extractExplorationSummary'];
  loadDebateComments: CommentStoreState['loadComments'];
  unloadComments: CommentStoreState['unloadComments'];
  saveDebate: DWStore['saveDebate'];
  debateGenerating: DWStore['debateGenerating'];
  compressOldTranscript: DWStore['compressOldTranscript'];
  communityReadOnly: DWStore['communityReadOnly'];
}) {
  const explorationExtracted = useRef<string | null>(null);
  const hasTriggeredOpening = useRef(false);
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const compressionCooldownRef = useRef<number>(0);

  // Listen for diagnostics popout window closing
  useEffect(() => {
    const unsub = api.onDiagnosticsPopoutClosed(() => {
      setDiagPopoutOpen(false);
    });
    return unsub;
  }, [setDiagPopoutOpen]);

  // Listen for debate popout window closing — release driver lock and reload state
  useEffect(() => {
    return initDebatePopoutCloseHandler(api);
  }, []);

  // Listen for re-extract claims requests from popout (t/226)
  useEffect(() => {
    const unsub = api.onReExtractClaims((entryId: string) => {
      void useDebateStore.getState().reExtractClaims(entryId);
    });
    return unsub;
  }, []);

  // Auto-extract exploration summary when an exploration debate closes
  useEffect(() => {
    if (
      activeDebate?.protocol_id === 'exploration'
      && activeDebate.phase === 'closed'
      && explorationExtracted.current !== activeDebate.id
    ) {
      explorationExtracted.current = activeDebate.id;
      extractExplorationSummary();
    }
  }, [activeDebate?.id, activeDebate?.phase, activeDebate?.protocol_id, extractExplorationSummary]);

  // Load comments when debate changes. Skip for community/read-only debates —
  // they live in a shared namespace with no personal comments blob, so the load
  // 404s repeatedly with a misleading "may have been deleted" error (t/2433).
  useEffect(() => {
    if (activeDebate && !communityReadOnly) {
      void loadDebateComments(activeDebate.id);
    }
    return () => unloadComments();
  }, [activeDebate?.id, communityReadOnly, loadDebateComments, unloadComments]);

  // Phase 8: Auto-save debounced (2s after last change)
  useEffect(() => {
    if (!activeDebate) return;
    if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = setTimeout(() => {
      void saveDebate('DebateWorkspace:autoSave');
    }, 2000);
    return () => {
      if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    };
  }, [activeDebate?.transcript.length, activeDebate?.updated_at, saveDebate]);

  // Phase 8: Auto-compress context when transcript grows large
  useEffect(() => {
    if (!activeDebate || debateGenerating) return;
    // t/917: a community debate is read-only and its projection has no context_summaries; never compress it.
    if (communityReadOnly) return;
    // t/3917: while an automatic run owns this debate (in this window or another), the run
    // compresses between rounds itself (clarificationSlice compressIfDue). Under Option A
    // the owner may not even mount this workspace. A viewer compressing would waste an AI
    // call whose save is skipped; the holder's UI compressing would race the run.
    if (useDebateStore.getState().driverIsRemote || isRunLeaseHeldLocally(activeDebate.id) || getRemoteRunLeaseHolder(activeDebate.id)) return;
    if (Date.now() < compressionCooldownRef.current) return;
    if (isCompressionDue(activeDebate)) {
      compressionCooldownRef.current = Date.now() + 60_000;
      void compressOldTranscript();
    }
  }, [activeDebate?.transcript.length, debateGenerating, communityReadOnly]);

  // Reset trigger flags when debate changes
  useEffect(() => {
    hasTriggeredOpening.current = false;
  }, [activeDebate?.id]);
}

function useDebateCoverage(activeDebate: DWStore['activeDebate']) {
  const coverageMap = useMemo<CoverageMap | null>(() => {
    if (!activeDebate?.document_analysis?.i_nodes?.length) return null;
    const anNodes = activeDebate.argument_network?.nodes ?? [];
    if (anNodes.length === 0) return null;
    const documentClaims = activeDebate.document_analysis.i_nodes.map(n => ({ id: n.id, text: n.text }));
    try {
      return computeCoverageMap(anNodes, documentClaims);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-workspace',
        level: 'warn',
        message: 'Coverage map computation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return null;
    }
  }, [activeDebate?.argument_network?.nodes, activeDebate?.document_analysis?.i_nodes]);

  const strengthWeighted = useMemo<StrengthWeightedCoverage | null>(() => {
    if (!coverageMap || !activeDebate?.argument_network) return null;
    const { nodes, edges } = activeDebate.argument_network;
    if (nodes.length === 0) return null;
    try {
      return computeStrengthWeightedCoverage(coverageMap, nodes, edges);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'debate-workspace',
        level: 'warn',
        message: 'Strength-weighted coverage computation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return null;
    }
  }, [coverageMap, activeDebate?.argument_network]);

  return { coverageMap, strengthWeighted };
}

// Walk up from the selection's anchor to find the enclosing statement card.
function findSelectedEntry(anchorNode: Node | null | undefined, currentTarget: EventTarget | null): { entryId: string; isPoverStatement: boolean } {
  let node = anchorNode as HTMLElement | null;
  let entryId = '';
  let isPoverStatement = false;
  while (node && node !== currentTarget) {
    if (node.dataset?.entryId) {
      entryId = node.dataset.entryId;
      isPoverStatement = node.dataset.isPover === 'true';
      break;
    }
    node = node.parentElement;
  }
  return { entryId, isPoverStatement };
}

// Rendered-text offset + active tier for a selection within a statement card (t/1694).
// The tier is the one the card shows, not the one stored: a saved 'convergence' shows as
// Reasoning (t/697, Quality t/467#84) and a saved 'medium' as Brief (t/701 §2). Exported for its test.
export function computeSelectionAnchor(
  selection: Selection,
  entry: ActiveTranscriptEntry,
  selectedText: string,
  defaultTier: DWStore['defaultDisplayTier'],
): { startOffset: number; endOffset: number; tier: DetailTier } {
  const isSub = ['opening', 'statement', 'fact-check', 'cross_respond'].includes(entry.type);
  const tier: DetailTier = isSub ? lengthTier(shownTier((entry as any).display_tier ?? defaultTier ?? 'detailed')) : 'detailed';
  let startOffset = 0;
  let endOffset = selectedText.length;
  const range = selection.getRangeAt(0);
  const anchorEl = range.startContainer instanceof Element
    ? range.startContainer
    : range.startContainer.parentElement;
  const container = anchorEl?.closest('.debate-statement-content') as HTMLElement | null;
  if (container) {
    // `selectedText` was trimmed; realign the offset to the trimmed start so
    // it points at the same text CommentOverlay will locate.
    const rawSelected = selection.toString();
    const leadingWs = rawSelected.length - rawSelected.trimStart().length;
    startOffset = renderedOffsetOf(container, range.startContainer, range.startOffset) + leadingWs;
    endOffset = startOffset + selectedText.length;
  }
  return { startOffset, endOffset, tier };
}

function useDebateSelectionMenu(activeDebate: DWStore['activeDebate'], defaultTier: DWStore['defaultDisplayTier']) {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [commentPopover, setCommentPopover] = useState<CommentPopoverState | null>(null);

  // t/4645: the right-click "Explain…" Gemini fallback — same copy→confirm→open sequence as
  // ExplainPanel's "Copy prompt & open Gemini" button. Lives here (outlives the context menu,
  // which closes immediately on click) so the confirmation still has somewhere to render.
  const [geminiToast, setGeminiToast] = useState<string | null>(null);
  const geminiToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (geminiToastTimerRef.current) clearTimeout(geminiToastTimerRef.current); }, []);

  const requestGeminiFallback = useCallback((prompt: string) => {
    // t/4645 (Design a11y re-check): a double trigger within the window must not open Gemini
    // twice — clear any pending timer from an earlier call before scheduling a new one.
    if (geminiToastTimerRef.current) clearTimeout(geminiToastTimerRef.current);
    void copyPromptForGemini(prompt).then((ok) => {
      if (!ok) {
        setGeminiToast("Couldn't copy the prompt to your clipboard — Gemini not opened.");
        geminiToastTimerRef.current = setTimeout(() => setGeminiToast(null), TOAST_DURATION_FEEDBACK);
        return;
      }
      setGeminiToast('Prompt copied. Paste it into Gemini.');
      geminiToastTimerRef.current = setTimeout(() => {
        void api.openExternal('https://gemini.google.com/app');
        setGeminiToast(null);
      }, TOAST_DURATION_FEEDBACK);
    });
  }, []);

  const buildMenuState = useCallback((container: EventTarget | null, x: number, y: number): ContextMenuState | null => {
    const selection = window.getSelection();
    const selectedText = selection?.toString().trim() || '';
    if (!selectedText) return null; // No selection → use default browser menu

    const { entryId, isPoverStatement } = findSelectedEntry(selection?.anchorNode, container);

    // Compute text offsets + active tier within the debate-statement-content element
    let startOffset = 0;
    let endOffset = selectedText.length;
    let tier: DetailTier = 'detailed';
    if (entryId && selection && selection.rangeCount > 0) {
      // Find the entry in the transcript to determine the active tier
      const entry = activeDebate?.transcript.find(e2 => e2.id === entryId);
      if (entry) {
        ({ startOffset, endOffset, tier } = computeSelectionAnchor(selection, entry, selectedText, defaultTier));
      }
    }

    return { x, y, selectedText, entryId, isPoverStatement, tier, startOffset, endOffset };
  }, [activeDebate?.transcript, defaultTier]);

  // Phase 7 (desktop right-click) + t/3382 (touch long-press-to-select, which never
  // fires `contextmenu` — iOS/Android intercept it with the native selection callout)
  // share one trigger model via the shared hook: show the menu once a selection is final.
  const { onContextMenu: handleContextMenu, onTouchEnd: handleTouchEnd } =
    useLongPressSelectionMenu(buildMenuState, setContextMenu);

  return {
    contextMenu, setContextMenu, commentPopover, setCommentPopover, handleContextMenu, handleTouchEnd,
    geminiToast, requestGeminiFallback,
  };
}

// ── Main component ───────────────────────────────────────

/** Which phase the debate is in, as the workspace's regions need it. */
function phaseFlags(activeDebate: ActiveDebateSession) {
  const isExploration = activeDebate.protocol_id === 'exploration';
  return {
    isClarificationPhase: activeDebate.phase === 'clarification' || activeDebate.phase === 'setup',
    isEditClaimsPhase: activeDebate.phase === 'edit-claims',
    isOpeningPhase: activeDebate.phase === 'opening',
    isDebatePhase: activeDebate.phase === 'debate' || activeDebate.phase === 'closed' || activeDebate.adaptive_staging?.phase_state?.current_phase != null,
    isExploration,
    isExplorationClosed: isExploration && activeDebate.phase === 'closed',
  };
}

interface DebateWorkspaceProps {
  onExport?: (format: string) => void;
  /** Opens the New Debate dialog with a topic prefilled (t/824); the panel's buttons are hidden without it. */
  onDebateTopic?: (topic: string) => void;
  exportStatus?: string | null;
}

/** t/3778: a Test my draft debate has its own page (keyed, so one debate’s step never carries to the next); the debate page never mounts for it,
 *  so it offers no chat, news report or term drafting (t/3818). */
export function DebateWorkspace(props: DebateWorkspaceProps = {}) {
  const draftDebate = useDebateStore(s => (s.activeDebate?.draft_test && !s.debateLoading ? s.activeDebate : null));
  if (!draftDebate) return <DebatePage {...props} />;
  return <div className="debate-workspace"><div className="debate-scroll-content"><WithDraftRunOff>{runOff => <DraftTestHost key={draftDebate.id} debate={draftDebate} draft={draftDebate.draft_test!} runOff={runOff} />}</WithDraftRunOff></div></div>;
}

function DebatePage({ onExport, exportStatus, onDebateTopic }: DebateWorkspaceProps) {
  const {
    activeDebate, debateLoading, debateError, debateGenerating,
    runClarification, runOpeningStatements, saveDebate, compressOldTranscript,
    diagnosticsEnabled, toggleDiagnostics, selectedDiagEntry,
    diagPopoutOpen, setDiagPopoutOpen, defaultTier, setDefaultTier,
    driverIsRemote,
    selectedRef, setSelectedRef,
    explorationSummary, extractExplorationSummary,
    communityReadOnly,
  } = useDebateStore(
    useShallow(s => ({
      activeDebate: s.activeDebate, debateLoading: s.debateLoading, debateError: s.debateError, debateGenerating: s.debateGenerating,
      runClarification: s.runClarification, runOpeningStatements: s.runOpeningStatements, saveDebate: s.saveDebate, compressOldTranscript: s.compressOldTranscript,
      diagnosticsEnabled: s.diagnosticsEnabled, toggleDiagnostics: s.toggleDiagnostics, selectedDiagEntry: s.selectedDiagEntry,
      diagPopoutOpen: s.diagPopoutOpen, setDiagPopoutOpen: s.setDiagPopoutOpen,
      // Header Text/Analysis control + statement display fallback bind to the
      // display tier (defaultDisplayTier, default Medium), NOT responseLength
      // (generation verbosity, default Detailed) — t/2318. shownTier: a saved 'convergence' opens on Reasoning (t/697).
      defaultTier: shownTier(s.defaultDisplayTier), setDefaultTier: s.setDefaultDisplayTier,
      driverIsRemote: s.driverIsRemote,
      selectedRef: s.selectedRef, setSelectedRef: s.setSelectedRef,
      explorationSummary: s.explorationSummary,
      extractExplorationSummary: s.extractExplorationSummary,
      communityReadOnly: s.communityReadOnly,
    }))
  );
  const { runSemanticSearch, setFindQuery: setStoreFindQuery, setFindMode: setStoreFindMode, setToolbarPanel } = useTaxonomyStore();
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const [showSetup, setShowSetup] = useState(false);
  const openSetup = useCallback(() => setShowSetup(true), []);
  const setupNaming = setupNamingFor(communityReadOnly, usePreferencesStore(s => s.viewMode) === 'advanced');
  const [showParamHistory, setShowParamHistory] = useState(false);
  const [showEvaluation, setShowEvaluation] = useState(false);
  const [debateChatOpen, setDebateChatOpen] = useState(false);
  const { commentsFile, loadComments: loadDebateComments, unloadComments, sidebarOpen: commentSidebarOpen, toggleSidebar: toggleCommentSidebar } = useCommentStore();

  useDebateWorkspaceEffects({
    activeDebate, setDiagPopoutOpen, extractExplorationSummary,
    loadDebateComments, unloadComments, saveDebate, debateGenerating, compressOldTranscript,
    communityReadOnly,
  });

  const handleSimilarPovSearch = useCallback((query: string) => {
    setStoreFindQuery(query);
    setStoreFindMode('semantic');
    setToolbarPanel('search');
    void runSemanticSearch(query, new Set(), new Set());
  }, [runSemanticSearch, setStoreFindQuery, setStoreFindMode, setToolbarPanel]);

  const handleChatNavigate = useCallback((cmd: NavigateCommand) => {
    if (cmd.entry) {
      const el = document.getElementById(`debate-entry-${cmd.entry}`);
      scrollWithin(el, { block: 'nearest' });
    }
  }, []);

  const synthTop = useSynthesisTop(activeDebate);
  // t/2253: the stored round titles, by the first entry id of each round (Debate Engine, t/2252).
  const storedRoundTitles = (activeDebate as { round_titles?: RoundTitlesLike } | null)?.round_titles;
  const roundTitles = useMemo(() => roundTitleMap(storedRoundTitles), [storedRoundTitles]);
  const roundHeadings = useRoundHeadings(activeDebate, roundTitles); // t/2336
  // t/1809: the Terms rows live inside the glossary scope below; a reporter there tells this level whether the Terms view exists.
  const [termsAvail, setTermsAvail] = useState<TermsAvailability | null>(null);
  // t/3167: the evidence items, shared by the outline entry, the Evidence page and each statement's link. A saved ?view=evidence is kept while a community copy's diagnostics load.
  const evidenceState = useEvidenceState(activeDebate);
  const evidenceAvail = useMemo(() => evidenceAvailability(activeDebate, evidenceState), [activeDebate, evidenceState]);
  // t/1768: Report / Brief / Transcript; the view sets the statement length.
  const { view, why, tier, sections, reportState, announcement, selectView, how, setHow, normaliseHow, openEntry, setEntryTab, normaliseEntry } = useDebateViewModel(activeDebate, synthTop, defaultTier, termsAvail, evidenceAvail);
  const entryApi = useMemo(() => ({ normaliseEntry }), [normaliseEntry]);
  const howRaw = useHowModel(activeDebate, view, how, setHow, normaliseHow, entryApi);
  const howView = useMemo(() => ({ ...howRaw, openEntry, setEntryTab }), [howRaw, openEntry, setEntryTab]);
  const setEntryDisplayTier = useDebateStore(s => s.setEntryDisplayTier);
  const {
    findVisible, findInput, setFindInput, findQuery, findCurrentIndex, findTotal, findOffsets,
    findNext, findPrev, openFind, closeFind, searchingTextView, findElsewhere,
  } = useDebateFind(activeDebate, synthTop, { defaultTier: tier, setEntryDisplayTier, pane: view });
  const { coverageMap, strengthWeighted } = useDebateCoverage(activeDebate);
  const {
    contextMenu, setContextMenu, commentPopover, setCommentPopover, handleContextMenu, handleTouchEnd,
    geminiToast, requestGeminiFallback,
  } = useDebateSelectionMenu(activeDebate, tier);

  // useFlag is a hook — hoist above the early returns below (rules-of-hooks, t/2299).
  const chatRedesign = useFlag('DEBATE_CHAT_REDESIGN');

  if (debateLoading) {
    return <div className="debate-workspace-loading" role="status">Loading debate...</div>;
  }

  if (!activeDebate) {
    return <div className="debate-workspace-loading">No debate selected</div>;
  }

  const { isClarificationPhase, isEditClaimsPhase, isOpeningPhase, isDebatePhase, isExploration, isExplorationClosed } = phaseFlags(activeDebate);
  const showRemoteOverlay = driverIsRemote && !!activeDebate;

  const toolbar = (viewControl: boolean) => (
    <DebateToolbar
      activeDebate={activeDebate}
      headerVariant
      isExploration={isExploration}
      onShowSetup={openSetup}
      setupLabel={setupNaming.label}
      commentSidebarOpen={commentSidebarOpen}
      toggleCommentSidebar={toggleCommentSidebar}
      commentsFile={commentsFile}
      exportStatus={exportStatus}
      onExport={onExport}
      diagnosticsEnabled={diagnosticsEnabled}
      toggleDiagnostics={toggleDiagnostics}
      defaultTier={defaultTier}
      setDefaultTier={setDefaultTier}
      onOpenFind={openFind}
      showViewControl={viewControl}
      textTier={tierOfView(view)}
    />
  );
  return (
    <GlossaryScope debate={activeDebate} community={communityReadOnly}>
    <EvidenceContext.Provider value={evidenceState}>
    <TermsAvailabilityReporter onChange={setTermsAvail} />
    <div className="debate-workspace-row" data-phase={isClarificationPhase ? 'setup' : undefined}>
    {chatRedesign && <TranscriptOutline transcript={activeDebate.transcript} view={view} onSelectView={selectView} reportSections={sections} reportState={reportState} announcement={announcement} how={howView.model} roundTitles={roundTitles} />}
    <div className="debate-workspace">
      {showSetup && <DebateSetupDialog
        activeDebate={activeDebate} title={setupNaming.title} onClose={() => setShowSetup(false)}
        coverage={coverageMap ? <CoverageBadge coverageMap={coverageMap} strengthWeighted={strengthWeighted} /> : undefined}
      />}

      {/* Find bar */}
      {findVisible && (
        <DebateFindBar
          input={findInput}
          query={findQuery}
          onInputChange={setFindInput}
          current={findCurrentIndex}
          total={findTotal}
          onPrev={findPrev}
          onNext={findNext}
          onClose={closeFind}
          searchingTextView={searchingTextView}
          view={view}
          elsewhere={findElsewhere}
          onShowElsewhere={selectView}
        />
      )}

      {/* Remote driver overlay — another window (the pop-out, or the main window when this is the pop-out) drives this debate */}
      <RemoteDriverOverlay show={showRemoteOverlay} inPopout={isDebatePopoutWindow()} />

      {/* Scrollable content: header (title+status+DEBATERS strip), debaters, transcript.
          The header scrolls with the transcript rather than staying pinned (user request):
          on a phone the fixed header consumed ~half the viewport. */}
      <div className="debate-scroll-content" data-view={view} onContextMenu={handleContextMenu} onTouchEnd={handleTouchEnd}>
        {view === 'report' && synthTop ? (
          <>
            <DebateHeader activeDebate={activeDebate} onShowSetup={openSetup} slim actions={toolbar(false)} />
            <SynthesisTop key={activeDebate.id} top={synthTop} debateId={activeDebate.id} transcript={activeDebate.transcript} findQuery={findQuery} findCurrentIndex={findCurrentIndex} onDebateTopic={onDebateTopic} debate={activeDebate} why={why} />
          </>
        ) : view === 'how' && activeDebate ? (
          // t/1812: How (details): the theory page or one Diagnostics item, loaded when opened.
          <>
            <DebateHeader activeDebate={activeDebate} onShowSetup={openSetup} slim actions={toolbar(false)} />
            <HowView debate={activeDebate} how={howView} />
          </>
        ) : view === 'terms' ? (
          // t/1809: Terms is its own view: the header and the terms index, no statements.
          <>
            <DebateHeader activeDebate={activeDebate} onShowSetup={openSetup} slim actions={toolbar(false)} />
            <DebateTermsSection />
          </>
        ) : view === 'evidence' ? (
          // t/3167: Evidence is its own view: the header and the table of everything collected, no statements.
          <>
            <DebateHeader activeDebate={activeDebate} onShowSetup={openSetup} slim actions={toolbar(false)} />
            <EvidencePage key={activeDebate.id} debateId={activeDebate.id} transcript={activeDebate.transcript} />
          </>
        ) : (
          <ViewTierContext.Provider value={tierOfView(view)}>
            <DebateHeader activeDebate={activeDebate} onShowSetup={openSetup} actions={toolbar(true)} />
            <DebateLeadImage debateId={activeDebate.id} leadImage={activeDebate.lead_image} source={leadImageSourceOf(activeDebate)} />
            <DebatePhaseHeader activeDebate={activeDebate} isDebatePhase={isDebatePhase} />
            <RetiredDebateModelNotice />
            <DebateTranscriptColumn
              roundHeadings={roundHeadings}
              synthesisEntryId={synthTop?.entry.id ?? null}
              view={view}
              activeDebate={activeDebate}
              debateGenerating={debateGenerating}
              findOffsets={findOffsets}
              findQuery={findQuery}
              findCurrentIndex={findCurrentIndex}
              diagnosticsEnabled={diagnosticsEnabled}
              selectedDiagEntry={selectedDiagEntry}
              transcriptEndRef={transcriptEndRef}
            />
            <DebateScrollPanels
              activeDebate={activeDebate}
              showEvaluation={showEvaluation}
              setShowEvaluation={setShowEvaluation}
              showParamHistory={showParamHistory}
              setShowParamHistory={setShowParamHistory}
            />
          </ViewTierContext.Provider>
        )}
      </div>

      {/* t/2472: the delete-undo toast is a row of this bottom stack, above the composer or notice, never over them (Design p/14#674). */}
      <div id={UNDO_SLOT_ID} className="debate-undo-slot" />

      {/* t/4905: a read-only community debate gets no composer or continue controls — a run would
          bill the viewer for someone else's debate and then be discarded. */}
      {!communityReadOnly && <DraftRunGate debate={activeDebate}><DebateActionRegion
        activeDebate={activeDebate}
        isExplorationClosed={isExplorationClosed}
        explorationSummary={explorationSummary}
        showRemoteOverlay={showRemoteOverlay}
        isClarificationPhase={isClarificationPhase}
        isEditClaimsPhase={isEditClaimsPhase}
        isOpeningPhase={isOpeningPhase}
        isDebatePhase={isDebatePhase}
        showParamHistory={showParamHistory}
        setShowParamHistory={setShowParamHistory}
        showEvaluation={showEvaluation}
        setShowEvaluation={setShowEvaluation}
        onExport={onExport}
      /></DraftRunGate>}

      {/* Diagnostics always uses popup window — no inline panel */}

      <DebateModals
        contextMenu={contextMenu}
        setContextMenu={setContextMenu}
        commentPopover={commentPopover}
        setCommentPopover={setCommentPopover}
        onSimilarPovSearch={handleSimilarPovSearch}
        commentSidebarOpen={commentSidebarOpen}
        commentsFile={commentsFile}
        geminiToast={geminiToast}
        onGeminiFallback={requestGeminiFallback}
      />
    </div>
    <DebateSideRail
      debateChatOpen={debateChatOpen}
      setDebateChatOpen={setDebateChatOpen}
      activeDebate={activeDebate}
      onChatNavigate={handleChatNavigate}
      selectedRef={selectedRef}
      setSelectedRef={setSelectedRef}
    />
    </div>
    </EvidenceContext.Provider>
    </GlossaryScope>
  );
}
