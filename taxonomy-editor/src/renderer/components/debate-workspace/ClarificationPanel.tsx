// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { draftMayCall, copyUse } from '../../bridge/draftConfinement';
import { useState, useRef, useEffect, useMemo, useCallback, type RefObject } from 'react';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useAnonDebatesOff } from '../../hooks/useAnonDebatesOff'; // t/968
import { anonRefusalOf, type AnonRefusal } from '../../bridge/anonLimit'; // t/968
import { AnonStartRefusal } from '../debate/NewDebateAnon'; // t/968
import { getGlobalRecorder } from '@lib/flight-recorder/index'; // t/968
import { useShallow } from 'zustand/react/shallow';
import { useTopicSeats } from '../../topic/seats';
import type { SpeakerId, TranscriptEntry, DocumentINode } from '../../types/debate';
import type { TopicCritique } from '@lib/debate/topicCritique';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { lineageMarkdownComponents } from '../../utils/lineageMatcher';
import { fixMarkdownLinks } from './utils';
import { entrySpeakerLabel } from './speakerHelpers';
import { TopicCritiqueCard, DIMENSION_LABELS, RATING_COLORS } from './TopicCritique';
import { MODELS_BY_BACKEND } from '../../hooks/useTaxonomyStore';
import { ModelPickerFlat } from '../shared/ModelPickerFlat';
import { explorationModelOptions } from './explorationModels';
import aiModelsRegistry from '../../../../../ai-models.json';
import { EXPLORATION_PRESET } from '@lib/debate/explorationPresetConfig';
import './ClarificationPanel.css';
import { spentPoolNotice } from '../../utils/freePoolNotice';
import { SpentPoolBanner } from './SpentPoolActions';
import { retryPausedSetupStep } from '../../hooks/useDebateStore/shared/retrySetupStep';

export function ClarificationCard({ entry }: { entry: TranscriptEntry }) {
  const meta = entry.metadata as Record<string, unknown> | undefined;
  const questions = meta?.questions as { question: string; options?: string[] }[] | undefined;

  if (questions && Array.isArray(questions) && questions.length > 0 && typeof questions[0] === 'object') {
    return (
      <div className="debate-statement debate-speaker-system debate-type-clarification" data-entry-id={entry.id}>
        <div className="debate-statement-header">
          <span className="debate-statement-speaker">{entrySpeakerLabel(entry)}</span>
          <span className="debate-statement-type">{entry.type}</span>
        </div>
        <div className="debate-statement-content markdown-body">
          <ol>
            {questions.map((q, i) => (
              <li key={i}>{typeof q === 'string' ? q : q.question}</li>
            ))}
          </ol>
        </div>
      </div>
    );
  }

  return (
    <div className="debate-statement debate-speaker-system debate-type-clarification" data-entry-id={entry.id}>
      <div className="debate-statement-header">
        <span className="debate-statement-speaker">{entrySpeakerLabel(entry)}</span>
        <span className="debate-statement-type">{entry.type}</span>
      </div>
      <div className="debate-statement-content markdown-body">
        <Markdown remarkPlugins={[remarkGfm]} components={lineageMarkdownComponents}>{fixMarkdownLinks(entry.content)}</Markdown>
      </div>
    </div>
  );
}

export function ClaimsEditor() {
  const { activeDebate, updateClaim, deleteClaim, proceedToOpening } = useDebateStore(
    useShallow(s => ({ activeDebate: s.activeDebate, updateClaim: s.updateClaim, deleteClaim: s.deleteClaim, proceedToOpening: s.proceedToOpening }))
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  if (!activeDebate?.document_analysis) return null;

  const claims = activeDebate.document_analysis.i_nodes;
  const tensions = activeDebate.document_analysis.tension_points;

  const startEdit = (claim: DocumentINode) => {
    setEditingId(claim.id);
    setEditText(claim.text);
  };

  const saveEdit = () => {
    if (editingId && editText.trim()) {
      updateClaim(editingId, editText.trim());
    }
    setEditingId(null);
    setEditText('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText('');
  };

  const typeColors: Record<string, string> = {
    empirical: '#4a9eff',
    normative: '#e67e22',
    definitional: '#9b59b6',
    assumption: '#95a5a6',
    evidence: '#27ae60',
  };

  return (
    <div className="debate-claims-editor">
      <div className="claims-editor-header">
        <h3>Review Extracted Claims</h3>
        <p className="cp-claims-editor-desc">
          {claims.length} claim{claims.length !== 1 ? 's' : ''} extracted from the source document.
          Edit or remove claims to focus the debate. Deleted claims won't be used in opening statements or moderator analysis.
        </p>
      </div>

      <div className="claims-editor-list">
        {claims.map((claim, i) => (
          <div key={claim.id} className="claims-editor-item">
            <div className="claims-editor-item-header">
              <span className="claims-editor-number">{i + 1}</span>
              <span
                className="claims-editor-type cp-claims-editor-type"
                // eslint-disable-next-line local/no-inline-style -- dynamic background keyed on claim.type
                style={{ background: typeColors[claim.type] ?? '#666' }}
              >
                {claim.type}
              </span>
              <span className="claims-editor-id cp-claims-editor-id">
                {claim.id}
              </span>
            </div>

            {editingId === claim.id ? (
              <div className="claims-editor-edit">
                <textarea
                  value={editText}
                  onChange={e => setEditText(e.target.value)}
                  rows={3}
                  className="cp-claims-editor-textarea"
                  autoFocus
                  onKeyDown={e => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveEdit();
                    if (e.key === 'Escape') cancelEdit();
                  }}
                />
                <div className="cp-claims-edit-buttons">
                  <button className="btn btn-sm btn-primary" onClick={saveEdit}>Save</button>
                  <button className="btn btn-sm" onClick={cancelEdit}>Cancel</button>
                </div>
              </div>
            ) : (
              <div className="claims-editor-text cp-claims-editor-text">
                {claim.text}
              </div>
            )}

            {editingId !== claim.id && (
              <div className="claims-editor-actions">
                <button className="btn btn-sm" onClick={() => startEdit(claim)} title="Edit this claim">
                  Edit
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => deleteClaim(claim.id)}
                  title="Remove this claim from the debate"
                >
                  Delete
                </button>
              </div>
            )}
          </div>
        ))}

        {claims.length === 0 && (
          <div className="cp-claims-empty">
            All claims have been removed. The debate will proceed without document-grounded claims.
          </div>
        )}
      </div>

      {tensions.length > 0 && (
        <div className="claims-editor-tensions">
          <h4 className="cp-tensions-heading">Tension Points</h4>
          {tensions.map((t, i) => (
            <div key={i} className="cp-tension-item">
              {t.description}
              <span className="cp-tension-count">
                ({t.i_node_ids.filter(id => claims.some(c => c.id === id)).length}/{t.i_node_ids.length} claims active)
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="claims-editor-footer">
        <button
          className="btn btn-primary"
          onClick={proceedToOpening}
        >
          Proceed to Opening Statements ({claims.length} claim{claims.length !== 1 ? 's' : ''})
        </button>
      </div>
    </div>
  );
}

interface StructuredQuestion {
  question: string;
  options: string[];
}

type ActiveDebate = NonNullable<ReturnType<typeof useDebateStore.getState>['activeDebate']>;
type OpeningOrder = ReturnType<typeof useDebateStore.getState>['openingOrder'];
type CheapModel = { value: string; label: string };

function optionsSummaryText(
  adaptiveStaging: ActiveDebate['adaptive_staging'],
  initialCrossRespondRounds: number,
  explorationModel: string | null,
  cheapModels: CheapModel[],
  keptModel: string | null,
): string {
  const pacing = adaptiveStaging?.enabled
    ? `Adaptive${adaptiveStaging.step_mode ? ' · Step' : ` · ${adaptiveStaging.pacing}`}`
    : `${initialCrossRespondRounds} rounds`;
  const picked = explorationModel
    ? cheapModels.find(m => m.value === explorationModel)?.label?.split(' (')[0] || ''
    : '';
  const shown = keptModel ?? picked;
  const model = shown ? ` · ${shown}` : '';
  return `${pacing}${model}`;
}

/** t/3823: the name of the model Explore First uses instead of the pick, when a debate on the author's own draft
 *  may not send it to the picked model's company. Null when the pick is used. */
function keptExplorationModel(debate: ActiveDebate, picked: string): string | null {
  if (draftMayCall(picked) || !debate.debate_model) return null;
  const label = aiModelsRegistry.models.find(m => m.id === debate.debate_model)?.label;
  return label?.split(' (')[0] ?? debate.debate_model;
}

function DebateOptionsPopover({
  adaptiveStaging,
  initialCrossRespondRounds,
  setInitialCrossRespondRounds,
  toggleStepMode,
  openingOrder,
  moveUp,
  moveDown,
  explorationModel,
  setExplorationModel,
  cheapModels,
  keptModel,
}: {
  adaptiveStaging: ActiveDebate['adaptive_staging'];
  initialCrossRespondRounds: number;
  setInitialCrossRespondRounds: (n: number) => void;
  toggleStepMode: () => void | Promise<void>;
  openingOrder: OpeningOrder;
  moveUp: (index: number) => void;
  moveDown: (index: number) => void;
  explorationModel: string | null;
  setExplorationModel: (v: string) => void;
  cheapModels: CheapModel[];
  keptModel: string | null;
}) {
  const seats = useTopicSeats();
  return (
    <div className="debate-options-popover" role="dialog" aria-label="Debate options">
      <div className="debate-options-section">
        <span className="debate-options-section-label">Pacing</span>
        {adaptiveStaging?.enabled ? (
          <>
            <span className="pacing-description">
              {adaptiveStaging.step_mode
                ? 'Step-by-step — 1 round at a time, manual stage control'
                : `Signal-driven phase transitions (${adaptiveStaging.pacing} pacing)`}
            </span>
            <div className="step-toggle-row">
              <button
                className={`btn btn-sm cp-step-toggle-btn${adaptiveStaging.step_mode ? ' active' : ''}`}
                onClick={() => void toggleStepMode()}
              >
                {adaptiveStaging.step_mode ? 'Step Mode' : 'Auto Mode'}
              </button>
            </div>
          </>
        ) : (
          <label className="cp-cross-respond-label">
            Cross-respond rounds:
            <select
              value={initialCrossRespondRounds}
              onChange={(e) => setInitialCrossRespondRounds(parseInt(e.target.value, 10))}
              title="Number of cross-respond rounds after openings"
            >
              {[1, 2, 3, 6, 9, 12, 15, 18, 21].map(n => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {openingOrder.length > 0 && (
        <div className="debate-options-section">
          <span className="debate-options-section-label">Speaking order</span>
          <div className="debate-opening-order">
            <ol className="debate-opening-order-list">
              {openingOrder.map((poverId, idx) => {
                const info = seats.find(s => s.key === poverId);
                if (!info) return null;
                return (
                  <li key={poverId} className="debate-opening-order-item">
                    {/* eslint-disable-next-line local/no-inline-style -- dynamic per-pover color */}
                    <span className="debate-opening-order-name" style={{ color: info.color }}>{info.label}</span>
                    <span className="debate-opening-order-btns">
                      <button className="debate-opening-order-btn" onClick={() => moveUp(idx)} disabled={idx === 0} title="Move left">&#9664;</button>
                      <button className="debate-opening-order-btn" onClick={() => moveDown(idx)} disabled={idx === openingOrder.length - 1} title="Move right">&#9654;</button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      )}
      <div className="debate-options-section">
        <span className="debate-options-section-label">Exploration model</span>
        <ModelPickerFlat options={cheapModels} value={explorationModel || cheapModels[0]?.value || ''} onChange={setExplorationModel} />
        {keptModel && (
          <span className="pacing-description">
            Explore First will use {keptModel}: a debate on your own draft stays with the company you chose.
          </span>
        )}
      </div>
    </div>
  );
}

function SetupActionButtons({
  overflowOpen,
  setOverflowOpen,
  overflowTriggerRef,
  overflowMenuRef,
  isGenerating,
  submitting,
  onExploreFirst,
  onRefine,
  onBeginDebate,
}: {
  overflowOpen: boolean;
  setOverflowOpen: (v: boolean) => void;
  overflowTriggerRef: RefObject<HTMLButtonElement | null>;
  overflowMenuRef: RefObject<HTMLDivElement | null>;
  isGenerating: boolean;
  submitting: boolean;
  onExploreFirst: () => void | Promise<void>;
  onRefine: () => void | Promise<void>;
  onBeginDebate: () => void | Promise<void>;
}) {
  // t/2112: which of the two layouts shows is the footer's own width, decided in ClarificationPanel.css (a container query at
  // 560 px): wide shows Explore First and Refine Topic inline and hides the trigger; narrow hides them and shows the trigger.
  // Both are always rendered, so no measurement is needed and every action stays reachable.
  return (
    <div className="debate-setup-actions">
      <div className="debate-overflow-anchor">
        <button
          ref={overflowTriggerRef}
          className="btn btn-ghost debate-overflow-trigger"
          onClick={() => {
            const opening = !overflowOpen;
            setOverflowOpen(opening);
            if (opening) setTimeout(() => overflowMenuRef.current?.querySelector<HTMLButtonElement>('button')?.focus(), 0);
          }}
          aria-haspopup="menu"
          aria-expanded={overflowOpen}
          aria-label="More actions"
          title="More actions"
        >
          ⋯
        </button>
        {overflowOpen && (
          <div className="debate-overflow-menu" ref={overflowMenuRef} role="menu">
            <button
              className="debate-overflow-item"
              role="menuitem"
              onClick={() => { setOverflowOpen(false); void onExploreFirst(); }}
              disabled={isGenerating || submitting}
            >
              Explore First
            </button>
            <button
              className="debate-overflow-item"
              role="menuitem"
              onClick={() => { setOverflowOpen(false); void onRefine(); }}
            >
              Refine Topic
            </button>
          </div>
        )}
      </div>
      <button
        className="btn btn-ghost debate-setup-action-btn debate-setup-collapsible"
        onClick={() => void onExploreFirst()}
        disabled={isGenerating || submitting}
        title="Run a quick exploration debate with a cheap model, then review findings before starting a full debate"
      >
        Explore First
      </button>
      <button
        className="btn debate-setup-action-btn debate-setup-collapsible"
        onClick={() => void onRefine()}
      >
        Refine Topic
      </button>
      <button
        className="btn btn-primary debate-setup-action-btn"
        onClick={onBeginDebate}
        disabled={isGenerating || submitting}
      >
        {isGenerating || submitting ? 'Starting…' : 'Begin Debate'}
      </button>
    </div>
  );
}

// Setup footer shown before clarifying questions exist — owns the debate-options
// popover and the responsive overflow menu for its action buttons.
function DebateSetupFooter() {
  const anonDebatesOff = useAnonDebatesOff(); // t/968
  const {
    activeDebate, debateGenerating,
    runClarification, beginDebate, runOpeningStatements,
    initialCrossRespondRounds, setInitialCrossRespondRounds,
    openingOrder, setOpeningOrder,
    toggleStepMode,
    explorationModel, setExplorationModel,
    topicCritiqueLoading,
  } = useDebateStore(
    useShallow(s => ({
      activeDebate: s.activeDebate, debateGenerating: s.debateGenerating,
      runClarification: s.runClarification, beginDebate: s.beginDebate, runOpeningStatements: s.runOpeningStatements,
      initialCrossRespondRounds: s.initialCrossRespondRounds, setInitialCrossRespondRounds: s.setInitialCrossRespondRounds,
      openingOrder: s.openingOrder, setOpeningOrder: s.setOpeningOrder,
      toggleStepMode: s.toggleStepMode,
      explorationModel: s.explorationModel, setExplorationModel: s.setExplorationModel,
      topicCritiqueLoading: s.topicCritiqueLoading,
    }))
  );

  // t/2105: the registry's debateTiers.basic models (one per backend), plus a saved model that is not among them.
  const cheapModels = useMemo(() => explorationModelOptions(MODELS_BY_BACKEND, aiModelsRegistry, explorationModel), [explorationModel]);

  const [submitting, setSubmitting] = useState(false);

  const pickedExploration = explorationModel || cheapModels[0]?.value || '';

  const handleBeginDebate = async () => {
    setSubmitting(true);
    try {
      await beginDebate();
      await runOpeningStatements('ClarificationPanel.beginDebate');
    } finally {
      setSubmitting(false);
    }
  };

  const exploreFirst = async (activeDebate: ActiveDebate) => {
    const model = draftMayCall(pickedExploration) ? pickedExploration : activeDebate.debate_model; // t/3823: a draft stays with its company
    const store = useDebateStore.getState();
    const topic = activeDebate.topic.final || activeDebate.topic.original;
    const povers = activeDebate.active_povers;
    const userIsPover = activeDebate.user_is_pover;

    const id = await store.createDebate(
      topic,
      povers,
      userIsPover,
      activeDebate.source_type,
      activeDebate.source_ref,
      activeDebate.source_content,
      model,
      'exploration',
      EXPLORATION_PRESET.temperature,
      activeDebate.audience,
      {
        pacing: EXPLORATION_PRESET.pacing,
        useAdaptiveStaging: false,
        background: activeDebate.topic.background,
        use: copyUse(activeDebate),
      },
    );
    await store.loadDebate(id);
    store.updatePhase('clarification');
    await store.saveDebate('explore-first-setup');
    await beginDebate();
    await runOpeningStatements('ClarificationPanel.exploreFirst');
  };

  // t/968 (Design p/25#383): with anonymous debates OFF, pressing Explore first says so (the t/961 line, with the sign-in
  // links) and makes no second debate; a server 403 anon_debates_disabled maps to the same line.
  const [exploreRefusal, setExploreRefusal] = useState<AnonRefusal | null>(null);

  const handleExploreFirst = async () => {
    if (!activeDebate) return;
    setExploreRefusal(null);
    if (anonDebatesOff) { setExploreRefusal({ kind: 'debates_disabled' }); return; }
    try {
      await exploreFirst(activeDebate);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'clarification-panel', level: 'error', message: 'Explore first failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      const refusal = anonRefusalOf(err);
      if (!refusal) throw err;
      setExploreRefusal(refusal);
    }
  };

  const [showOptions, setShowOptions] = useState(false);
  const optionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showOptions) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (optionsRef.current && !optionsRef.current.contains(e.target as Node)) {
        setShowOptions(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowOptions(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [showOptions]);

  const moveUp = (index: number) => {
    if (index <= 0) return;
    const next = [...openingOrder];
    [next[index - 1], next[index]] = [next[index], next[index - 1]];
    setOpeningOrder(next);
  };

  const moveDown = (index: number) => {
    if (index >= openingOrder.length - 1) return;
    const next = [...openingOrder];
    [next[index], next[index + 1]] = [next[index + 1], next[index]];
    setOpeningOrder(next);
  };

  // Overflow menu for narrow footers (t/2112: shown by CSS from the footer's own width, no measurement).
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowTriggerRef = useRef<HTMLButtonElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!overflowOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (overflowMenuRef.current && !overflowMenuRef.current.contains(e.target as Node) &&
          overflowTriggerRef.current && !overflowTriggerRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
        overflowTriggerRef.current?.focus();
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOverflowOpen(false); overflowTriggerRef.current?.focus(); }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => { document.removeEventListener('mousedown', handleClickOutside); document.removeEventListener('keydown', handleEscape); };
  }, [overflowOpen]);

  if (!activeDebate) return null;

  const isGenerating = !!debateGenerating;

  return (
    <div className="debate-clarification-choice">
      {activeDebate.topic.critique && (activeDebate.topic.critique as TopicCritique).composite_score < 14 && (
        <div className="debate-action-hint debate-refine-nudge">
          Topic scored <strong>{(activeDebate.topic.critique as TopicCritique).composite_score}/20</strong> — refining can sharpen the debate.
        </div>
      )}
      {/* t/968: full width, above the button row: in the narrow status zone the notice clipped and overlapped the buttons at 390. */}
      {exploreRefusal && <div className="debate-setup-refusal"><AnonStartRefusal refusal={exploreRefusal} /></div>}
      <div className="debate-setup-footer">
        <div className="debate-options-anchor" ref={optionsRef}>
          <button
            className="debate-options-trigger"
            onClick={() => setShowOptions(v => !v)}
            aria-expanded={showOptions}
            aria-haspopup="true"
          >
            <span className="options-icon">{'⚙'}</span>
            <span>Debate options</span>
            <span className="options-summary">
              {optionsSummaryText(activeDebate.adaptive_staging, initialCrossRespondRounds, explorationModel, cheapModels, keptExplorationModel(activeDebate, pickedExploration))}
            </span>
          </button>
          {showOptions && (
            <DebateOptionsPopover
              adaptiveStaging={activeDebate.adaptive_staging}
              initialCrossRespondRounds={initialCrossRespondRounds}
              setInitialCrossRespondRounds={setInitialCrossRespondRounds}
              toggleStepMode={toggleStepMode}
              openingOrder={openingOrder}
              moveUp={moveUp}
              moveDown={moveDown}
              explorationModel={explorationModel}
              setExplorationModel={setExplorationModel}
              cheapModels={cheapModels}
              keptModel={keptExplorationModel(activeDebate, pickedExploration)}
            />
          )}
        </div>
        <div className="debate-setup-status-zone">
          {topicCritiqueLoading && (
            <span className="debate-setup-status">
              <span className="debate-setup-spinner" aria-hidden="true" />
              Evaluating topic quality…
            </span>
          )}
        </div>
        <SetupActionButtons
          overflowOpen={overflowOpen}
          setOverflowOpen={setOverflowOpen}
          overflowTriggerRef={overflowTriggerRef}
          overflowMenuRef={overflowMenuRef}
          isGenerating={isGenerating}
          submitting={submitting}
          onExploreFirst={handleExploreFirst}
          onRefine={runClarification}
          onBeginDebate={handleBeginDebate}
        />
      </div>
    </div>
  );
}

function deriveStructuredQuestions(activeDebate: ActiveDebate): StructuredQuestion[] | null {
  const clarificationEntry = activeDebate.transcript.find(e => e.type === 'clarification');
  const rawQuestions = (clarificationEntry?.metadata as Record<string, unknown>)?.questions;
  return Array.isArray(rawQuestions) && rawQuestions.length > 0 && typeof rawQuestions[0] === 'object' && rawQuestions[0] !== null && 'options' in (rawQuestions[0] as Record<string, unknown>)
    ? (rawQuestions as StructuredQuestion[]).filter(q => q.options && q.options.length > 0)
    : null;
}

function StructuredQuestionList({
  structuredQuestions,
  selections,
  otherTexts,
  isGenerating,
  submitting,
  anyAnswered,
  onPillSelect,
  setOtherTexts,
  onSubmit,
  onBegin,
}: {
  structuredQuestions: StructuredQuestion[];
  selections: Record<number, string>;
  otherTexts: Record<number, string>;
  isGenerating: boolean;
  submitting: boolean;
  anyAnswered: boolean;
  onPillSelect: (qIdx: number, option: string) => void;
  setOtherTexts: (updater: (prev: Record<number, string>) => Record<number, string>) => void;
  onSubmit: () => void | Promise<void>;
  onBegin: () => void | Promise<void>;
}) {
  return (
    <div className="cq-questions">
      {structuredQuestions.map((q, qIdx) => (
        <div key={qIdx} className="cq-question-card">
          <div className="cq-question-text">{q.question}</div>
          <div className="cq-options">
            {q.options.map((opt, oIdx) => (
              <button
                key={oIdx}
                className={`cq-option-pill ${selections[qIdx] === opt ? 'selected' : ''}`}
                onClick={() => onPillSelect(qIdx, opt)}
                disabled={isGenerating || submitting}
              >
                {selections[qIdx] === opt && <span className="cq-check">{'✓'} </span>}
                {opt}
              </button>
            ))}
            <button
              className={`cq-option-pill cq-option-pill-other ${selections[qIdx] === '__other__' ? 'selected' : ''}`}
              onClick={() => onPillSelect(qIdx, '__other__')}
              disabled={isGenerating || submitting}
            >
              Other...
            </button>
          </div>
          {selections[qIdx] === '__other__' && (
            <input
              className="cq-option-other-input"
              type="text"
              placeholder="Type your answer..."
              value={otherTexts[qIdx] ?? ''}
              onChange={e => setOtherTexts(prev => ({ ...prev, [qIdx]: e.target.value }))}
              disabled={isGenerating || submitting}
              autoFocus
            />
          )}
        </div>
      ))}
      <div className="debate-clarification-buttons">
        <button
          className="btn btn-primary"
          onClick={onSubmit}
          disabled={!anyAnswered || isGenerating || submitting}
        >
          {submitting ? 'Synthesizing...' : 'Continue'}
        </button>
        <button
          className="btn"
          onClick={onBegin}
          disabled={isGenerating || submitting}
        >
          Skip — Start Debating
        </button>
      </div>
    </div>
  );
}

function FreeformAnswer({
  answer,
  setAnswer,
  isGenerating,
  submitting,
  onSubmit,
  onBegin,
}: {
  answer: string;
  setAnswer: (v: string) => void;
  isGenerating: boolean;
  submitting: boolean;
  onSubmit: () => void | Promise<void>;
  onBegin: () => void | Promise<void>;
}) {
  return (
    <div className="debate-clarification-input">
      <textarea
        className="debate-answer-textarea"
        placeholder="Your answers..."
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        rows={3}
        disabled={isGenerating || submitting}
      />
      <div className="debate-clarification-buttons">
        <button
          className="btn btn-primary"
          onClick={onSubmit}
          disabled={!answer.trim() || isGenerating || submitting}
        >
          {submitting ? 'Synthesizing...' : 'Submit Answers'}
        </button>
        <button
          className="btn"
          onClick={onBegin}
          disabled={isGenerating || submitting}
        >
          Skip — Start Debating
        </button>
      </div>
    </div>
  );
}

// Structured/freeform clarification answer capture, shown once questions exist.
function ClarificationQuestions() {
  const {
    activeDebate, debateGenerating,
    submitAnswersAndSynthesize, beginDebate, runOpeningStatements,
  } = useDebateStore(
    useShallow(s => ({
      activeDebate: s.activeDebate, debateGenerating: s.debateGenerating,
      submitAnswersAndSynthesize: s.submitAnswersAndSynthesize, beginDebate: s.beginDebate, runOpeningStatements: s.runOpeningStatements,
    }))
  );
  const [answer, setAnswer] = useState('');
  const [selections, setSelections] = useState<Record<number, string>>({});
  const [otherTexts, setOtherTexts] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);

  if (!activeDebate) return null;

  const isGenerating = !!debateGenerating;
  const structuredQuestions = deriveStructuredQuestions(activeDebate);

  const anyAnswered = structuredQuestions
    ? structuredQuestions.some((_, i) => {
        const sel = selections[i];
        return sel === '__other__' ? (otherTexts[i] ?? '').trim().length > 0 : !!sel;
      })
    : answer.trim().length > 0;

  const handlePillSelect = (qIdx: number, option: string) => {
    setSelections(prev => ({ ...prev, [qIdx]: prev[qIdx] === option ? '' : option }));
  };

  const handleSubmitAnswers = async () => {
    if (submitting) return;
    setSubmitting(true);
    if (structuredQuestions) {
      const qaText = structuredQuestions
        .map((q, i) => {
          const sel = selections[i];
          if (!sel) return null;
          const answerText = sel === '__other__' ? (otherTexts[i] ?? '').trim() : sel;
          return answerText ? `Q: ${q.question}\nA: ${answerText}` : null;
        })
        .filter(Boolean)
        .join('\n\n');
      await submitAnswersAndSynthesize(qaText);
    } else {
      await submitAnswersAndSynthesize(answer.trim());
    }
    setAnswer('');
    setSelections({});
    setOtherTexts({});
    setSubmitting(false);
  };

  const handleBeginDebate = async () => {
    await beginDebate();
    await runOpeningStatements('ClarificationPanel.answersBeginDebate');
  };

  return (
    <>
      <div className="debate-action-hint">Answer their questions to sharpen the topic, or skip ahead.</div>
      {structuredQuestions ? (
        <StructuredQuestionList
          structuredQuestions={structuredQuestions}
          selections={selections}
          otherTexts={otherTexts}
          isGenerating={isGenerating}
          submitting={submitting}
          anyAnswered={anyAnswered}
          onPillSelect={handlePillSelect}
          setOtherTexts={setOtherTexts}
          onSubmit={handleSubmitAnswers}
          onBegin={handleBeginDebate}
        />
      ) : (
        <FreeformAnswer
          answer={answer}
          setAnswer={setAnswer}
          isGenerating={isGenerating}
          submitting={submitting}
          onSubmit={handleSubmitAnswers}
          onBegin={handleBeginDebate}
        />
      )}
    </>
  );
}

// Phase-driven body: picks the setup footer, generating hint, question capture,
// or synthesizing hint based on transcript/phase state.
function ClarificationBody() {
  const { activeDebate, debateGenerating } = useDebateStore(
    useShallow(s => ({ activeDebate: s.activeDebate, debateGenerating: s.debateGenerating }))
  );

  if (!activeDebate) return null;

  const isGenerating = !!debateGenerating;
  const hasClarifications = activeDebate.transcript.some((e) => e.type === 'clarification');
  const hasAnswers = activeDebate.transcript.some((e) => e.type === 'answer');
  const hasRefinedTopic = activeDebate.topic.refined !== null;

  return (
    <>
      {!hasClarifications && !isGenerating && <DebateSetupFooter />}

      {!hasClarifications && isGenerating && (
        <div className="debate-action-hint">Generating clarifying questions...</div>
      )}

      {hasClarifications && !hasAnswers && !hasRefinedTopic && <ClarificationQuestions />}

      {hasClarifications && hasAnswers && activeDebate.phase === 'clarification' && (
        <div className="debate-action-hint">
          {isGenerating ? 'Synthesizing topic and starting debate...' : 'Starting debate...'}
        </div>
      )}
    </>
  );
}

/** t/3730: a spent free pool gets sign-in or a key, and Retry once it can work; other errors are text, as before. */
function ClarificationError({ message }: { message: string }) {
  if (!spentPoolNotice(message)) return <div className="debate-error">{message}</div>;
  const { getState } = useDebateStore;
  return <SpentPoolBanner message={message} onRetry={() => { void retryPausedSetupStep(getState); }} onDismiss={() => getState().setError(null)} />;
}

export function ClarificationActions() {
  const {
    activeDebate,
    runTopicCritique, reEvaluateSuggestedTopic, topicCritiqueLoading, updateTopic,
    debateError,
  } = useDebateStore(
    useShallow(s => ({
      activeDebate: s.activeDebate,
      runTopicCritique: s.runTopicCritique, reEvaluateSuggestedTopic: s.reEvaluateSuggestedTopic, topicCritiqueLoading: s.topicCritiqueLoading, updateTopic: s.updateTopic,
      debateError: s.debateError,
    }))
  );

  const critiqueTriggered = useRef(false);
  useEffect(() => {
    if (activeDebate?.source_type === 'topic' && !activeDebate.topic.critique && !critiqueTriggered.current && !topicCritiqueLoading) {
      critiqueTriggered.current = true;
      void runTopicCritique();
    }
  }, [activeDebate?.id]); // intentionally limited deps — only re-run on debate change

  if (!activeDebate) return null;

  return (
    <div className="debate-action-bar">
      {debateError && <ClarificationError message={debateError} />}

      {activeDebate.topic.critique && (
        <TopicCritiqueCard
          critique={activeDebate.topic.critique as TopicCritique}
          suggestedCritique={activeDebate.topic.suggested_critique as TopicCritique | undefined}
          currentTopicText={activeDebate.topic.final}
          isLoading={topicCritiqueLoading}
          onUseSuggested={(suggested) => {
            updateTopic({ final: suggested });
            updateTopic({ critique: undefined } as any);
            critiqueTriggered.current = false;
            void runTopicCritique();
          }}
          onReEvaluateSuggested={(editedTopic) => {
            void reEvaluateSuggestedTopic(editedTopic);
          }}
        />
      )}

      <ClarificationBody />
    </div>
  );
}

export function RefinedTopicEditor() {
  const { activeDebate, updateTopic, saveDebate, runClarification, debateGenerating } = useDebateStore(
    useShallow(s => ({ activeDebate: s.activeDebate, updateTopic: s.updateTopic, saveDebate: s.saveDebate, runClarification: s.runClarification, debateGenerating: s.debateGenerating }))
  );
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');

  if (!activeDebate?.topic.refined) return null;

  const handleStartEdit = () => {
    setEditText(activeDebate.topic.final);
    setEditing(true);
  };

  const handleSave = async () => {
    updateTopic({ final: editText.trim() });
    setEditing(false);
    await saveDebate('ClarificationPanel:editTopic');
  };

  const handleCancel = () => {
    setEditing(false);
  };

  const handleRevert = () => {
    updateTopic({ refined: null, final: activeDebate.topic.original });
  };

  const isGenerating = !!debateGenerating;
  const isChanged = activeDebate.topic.final !== activeDebate.topic.original;

  return (
    <div className="debate-refined-topic">
      <div className="debate-refined-topic-label">Refined Topic</div>
      {editing ? (
        <div className="debate-refined-topic-edit">
          <textarea
            className="debate-answer-textarea"
            value={editText}
            onChange={(e) => setEditText(e.target.value)}
            rows={2}
            autoFocus
          />
          <div className="debate-clarification-buttons">
            <button className="btn btn-sm btn-primary" onClick={handleSave}>Save</button>
            <button className="btn btn-sm" onClick={handleCancel}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="debate-refined-topic-text" onClick={handleStartEdit} title="Click to edit">
          {activeDebate.topic.final}
        </div>
      )}
      {!editing && (
        <div className="debate-refined-topic-actions">
          <button className="btn btn-sm" onClick={handleStartEdit} disabled={isGenerating} title="Manually edit the topic text">
            Edit
          </button>
          <button className="btn btn-sm btn-refine" onClick={() => void runClarification()} disabled={isGenerating} title="Run refinement again on the current topic">
            Re-refine
          </button>
          {isChanged && (
            <button className="btn btn-sm" onClick={handleRevert} disabled={isGenerating} title="Revert to the original topic">
              Revert to Original
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function TopicScoreComparison() {
  const activeDebate = useDebateStore(s => s.activeDebate);
  const [showDetails, setShowDetails] = useState(false);

  if (!activeDebate?.topic.critique || !activeDebate.topic.refined_critique) return null;

  const old = activeDebate.topic.critique as TopicCritique;
  const neu = activeDebate.topic.refined_critique as TopicCritique;
  const delta = neu.composite_score - old.composite_score;
  const deltaColor = delta > 0 ? RATING_COLORS.strong : delta < 0 ? RATING_COLORS.weak : 'var(--text-muted)';

  const structuralKeys = ['crux_density', 'evidence_coverage', 'bdi_heterogeneity', 'abstraction_level', 'situation_activation'] as const;
  const frameKeys = ['conditionality', 'mechanism', 'stakeholder', 'tension', 'scope'] as const;

  const scoreCell = (val: number, max: number) => (
    // eslint-disable-next-line local/no-inline-style -- dynamic color keyed on score value
    <span className="cp-score-cell" style={{ color: val === 0 ? RATING_COLORS.weak : val === max ? RATING_COLORS.strong : RATING_COLORS.fair }}>{val}/{max}</span>
  );

  const deltaCell = (oldVal: number, newVal: number) => {
    const d = newVal - oldVal;
    if (d === 0) return <span className="cp-delta-neutral">—</span>;
    // eslint-disable-next-line local/no-inline-style -- dynamic color keyed on delta sign
    return <span className="cp-score-cell" style={{ color: d > 0 ? RATING_COLORS.strong : RATING_COLORS.weak }}>{d > 0 ? '+' : ''}{d}</span>;
  };

  return (
    <div className="cp-score-comparison">
      <div className="cp-score-summary-row">
        <span className="cp-score-label">Topic Score</span>
        <div className="cp-score-badges">
          {/* eslint-disable-next-line local/no-inline-style -- dynamic rating-derived background/color */}
          <span className="cp-score-badge" style={{
            background: `${RATING_COLORS[old.rating]}18`, color: RATING_COLORS[old.rating],
          }}>
            Original: {old.composite_score}/20
          </span>
          <span className="cp-score-arrow">→</span>
          {/* eslint-disable-next-line local/no-inline-style -- dynamic rating-derived background/color */}
          <span className="cp-score-badge" style={{
            background: `${RATING_COLORS[neu.rating]}18`, color: RATING_COLORS[neu.rating],
          }}>
            Refined: {neu.composite_score}/20
          </span>
          {/* eslint-disable-next-line local/no-inline-style -- dynamic delta color */}
          <span className="cp-score-delta" style={{ color: deltaColor }}>
            ({delta > 0 ? '+' : ''}{delta})
          </span>
        </div>
        <button
          className="btn btn-sm cp-score-compare-btn"
          onClick={() => setShowDetails(d => !d)}
        >
          {showDetails ? 'Hide' : 'Compare'}
        </button>
      </div>

      {showDetails && (
        <div className="cp-score-details">
          <table className="cp-score-table">
            <thead>
              <tr className="cp-row-border-bottom">
                <th className="cp-th-left">Dimension</th>
                <th className="cp-th-center">Original</th>
                <th className="cp-th-center">Refined</th>
                <th className="cp-th-center">Δ</th>
              </tr>
            </thead>
            <tbody>
              <tr className="cp-row-border-bottom">
                <td colSpan={4} className="cp-section-header">
                  Structural (taxonomy alignment)
                </td>
              </tr>
              {structuralKeys.map(key => (
                <tr key={key}>
                  <td className="cp-td-label">{DIMENSION_LABELS[key]}</td>
                  <td className="cp-td-center">{scoreCell(old.structural_score[key] as number, 2)}</td>
                  <td className="cp-td-center">{scoreCell(neu.structural_score[key] as number, 2)}</td>
                  <td className="cp-td-center">{deltaCell(old.structural_score[key] as number, neu.structural_score[key] as number)}</td>
                </tr>
              ))}
              <tr className="cp-subtotal-row">
                <td className="cp-td-subtotal">Subtotal</td>
                <td className="cp-td-center">{old.structural_score.total}/10</td>
                <td className="cp-td-center">{neu.structural_score.total}/10</td>
                <td className="cp-td-center">{deltaCell(old.structural_score.total, neu.structural_score.total)}</td>
              </tr>

              {old.frame_score && neu.frame_score && (
                <>
                  <tr className="cp-row-border-bottom">
                    <td colSpan={4} className="cp-section-header-lg">
                      Frame (linguistic quality)
                    </td>
                  </tr>
                  {frameKeys.map(key => (
                    <tr key={key}>
                      <td className="cp-td-label">{DIMENSION_LABELS[key]}</td>
                      <td className="cp-td-center">{scoreCell(old.frame_score![key] as number, 2)}</td>
                      <td className="cp-td-center">{scoreCell(neu.frame_score![key] as number, 2)}</td>
                      <td className="cp-td-center">{deltaCell(old.frame_score![key] as number, neu.frame_score![key] as number)}</td>
                    </tr>
                  ))}
                  <tr className="cp-subtotal-row">
                    <td className="cp-td-subtotal">Subtotal</td>
                    <td className="cp-td-center">{old.frame_score.total}/10</td>
                    <td className="cp-td-center">{neu.frame_score.total}/10</td>
                    <td className="cp-td-center">{deltaCell(old.frame_score.total, neu.frame_score.total)}</td>
                  </tr>
                  {old.frame_score.actor_specificity != null && neu.frame_score.actor_specificity != null && (
                    <>
                      <tr className="cp-row-border-bottom">
                        <td colSpan={4} className="cp-section-header-danger">
                          Political Operationality
                        </td>
                      </tr>
                      {(['actor_specificity', 'decision_proximity', 'constituency_impact'] as const).map(key => {
                        const ov = old.frame_score![key] as number | undefined;
                        const nv = neu.frame_score![key] as number | undefined;
                        if (ov == null || nv == null) return null;
                        return (
                          <tr key={key}>
                            <td className="cp-td-label">{DIMENSION_LABELS[key]}</td>
                            <td className="cp-td-center">{scoreCell(ov, 2)}</td>
                            <td className="cp-td-center">{scoreCell(nv, 2)}</td>
                            <td className="cp-td-center">{deltaCell(ov, nv)}</td>
                          </tr>
                        );
                      })}
                    </>
                  )}
                </>
              )}

              <tr className="cp-composite-row">
                <td className="cp-td-composite-label">Composite</td>
                <td className="cp-td-composite-center">{old.composite_score}/20</td>
                <td className="cp-td-composite-center">{neu.composite_score}/20</td>
                {/* eslint-disable-next-line local/no-inline-style -- dynamic delta color */}
                <td className="cp-td-composite-center" style={{ color: deltaColor }}>{delta > 0 ? '+' : ''}{delta}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
