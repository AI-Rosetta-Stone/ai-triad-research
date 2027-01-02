// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useIsAiTopic } from '../../topic/useIsAiTopic';
import { topicKey } from '../../topic/rememberedState';
import { useState, useMemo, useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction, ReactNode } from 'react';
import { User } from 'lucide-react'; // t/2498: the icon set's user glyph (currentColor) replaces the emoji
import { useFocusTrap, useMediaQuery } from './NewDebateDialog.hooks';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useShallow } from 'zustand/react/shallow';
import { useTaxonomyStore, AI_BACKENDS, FALLBACK_CHAINS, backendForModelWithFallback, initAIModels, type AIBackend } from '../../hooks/useTaxonomyStore';
import { DEBATE_AUDIENCES } from '../../types/debate';
import type { SpeakerId, DebateSourceType, DebateAudience, SeatTag } from '../../types/debate';
import { DEBATE_PROTOCOLS } from '../../data/debateProtocols';
import { DEFAULT_AUDIENCE } from '@lib/debate/types';
import { CampGlyph, useSpeakerCamp } from '../shared/CampGlyph';
import { ProfileLink } from '../perspectiveProfile/ProfileLink';
import { debaterLine } from './debaterLine';
import { ModelPicker } from '../shared/ModelPicker';
import './NewDebateDialog.css';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { loadProvisionalWeights } from '@lib/debate/phaseTransitions';
import { useTierInfo, isFreeTier, type TierInfo } from '../../hooks/useTierInfo';
import { useGeminiOnboarding } from '../../hooks/useGeminiOnboarding';
import { useAuthStatus, useUserProfile } from '../../hooks/useAuthStatus';
import { useDialog } from '../shared/useDialog'; // t/4909
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { useSelectedModelMissing } from '../../hooks/useAvailableModels';
import { GeminiOnboardingModal } from '../settings/GeminiOnboardingModal';
import { savedChoices } from './newDebateOptions';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { DebateUseSwitch, DraftFields } from './NewDebateUse';
import { sendableSource, startRefusedLine, useOneAtATime } from './DraftTierGate';
import { draftAccess } from '../../bridge/draftFreeTier';
import { draftNoKey, draftStartGate, DraftStartModelNotes, startAllowed } from './DraftModelLine';
import { draftSetup, type DraftCompanies } from './draftRecipients';
import { useNewDebateDraft, useUseFocus, type DebateUse, type NewDebateDraft } from './newDebateDraft';
import { SettingsToggleRow } from './SettingsToggleRow';
import { AnonPresetNote, AnonCustomiseNote, AnonStartRefusal, anonLockedProps, isAnonLockedPreset, LockedPresetTime } from './NewDebateAnon';
import { OnFreeKeyContext, OwnKeyLine, FreeKeyStartLine, useFreeKey } from './freeKeyDebate';
import { anonRefusalOf, OWN_KEY_DEBATE_LINES, type AnonRefusal } from '../../bridge/anonLimit';
import { useAnonDebatesOff } from '../../hooks/useAnonDebatesOff'; // t/961, t/968
import { SeatTagPicker, seatTagLabel, seatTagRefusal, seatTagIssueMessage, registryOrNull, useTagRegistry } from './SeatTagPicker';
import { pageAddress } from '../../lib/siteAddress';
import { campFile } from '../../hooks/useTaxonomyStore/campFiles'; // t/2674 PR1
import { useTopicSeats, type SeatKey } from '../../topic/seats';

// t/4773: matches ModelPicker's own "Default 0.8." hint, so the slider's stated default is true.
const DEFAULT_DEBATE_TEMPERATURE = 0.8;
// t/1514 (PI D-71 (a)): Ollama is allowed in debates. A local model that fails a structured step stops the debate with a clear error;
// ModelPicker shows the one-line note on selection.

const LS_LAST_AUDIENCE = 'taxonomy-editor-last-debate-audience';
const LS_TOPIC_QUEUE   = 'taxonomy-editor-topic-queue';
const LS_CUSTOM_PRESETS = 'taxonomy-editor-custom-presets';

export type DialecticalStyle = 'adversarial' | 'deliberative' | 'integrative';

const STYLE_PRESETS: { id: DialecticalStyle; label: string; desc: string }[] = [
  { id: 'adversarial', label: 'Adversarial', desc: 'Direct challenge. Western academic debate norms.' },
  { id: 'deliberative', label: 'Deliberative', desc: 'Consensus-oriented. Longer exploration, faster synthesis.' },
  { id: 'integrative', label: 'Integrative', desc: 'Harmony-seeking. Reframing over rebuttal.' },
];

interface NewDebateDialogProps {
  onClose: () => void; initialTopic?: string; initialPovers?: readonly SpeakerId[]; // t/4563 starter-chip prefill (mirrors NewChatDialog); omitted ⇒ unprefilled
  /** t/831: the source debate's audience ('Debate this question'); omitted ⇒ the last-used audience. */
  initialAudience?: DebateAudience;
  /** t/1491 (Home): open with the source adder already on 'document' or 'url'; omitted ⇒ the plain topic form. */
  initialSourceType?: 'document' | 'url';
  // t/3304: a debate started from a policy. The background opens filled but unfocused; the policy id is stored as the debate's source.
  initialBackground?: string;
  /** t/3772: the use the home button chose; unset opens 'Explore a question'. */
  initialUse?: DebateUse;
  policyId?: string;
  /** Called when the debate has been created, before onClose. */
  onCreated?: () => void;
}


// ── Module-level helpers ──────────────────────────────────────────────────────

function useSeatKeys(): readonly SeatKey[] {
  const seats = useTopicSeats();
  return useMemo(() => seats.map((seat) => seat.key), [seats]);
}

// t/4563: ?? defaults live here, not in NewDebateDialog's body (local/complexity-budget)
function seedTopicAndPovers(
  initialTopic: string | undefined,
  initialPovers: readonly SpeakerId[] | undefined,
  seatKeys: readonly SeatKey[],
): { topic: string; povers: Set<SpeakerId> } {
  // t/3127: a starter that names another topic's camps seats this topic's camps instead.
  const known = initialPovers?.filter((id) => (seatKeys as readonly SpeakerId[]).includes(id));
  return { topic: initialTopic ?? '', povers: new Set<SpeakerId>(known?.length ? known : seatKeys) };
}
async function fetchDebateUrlContent(sourceRef: string): Promise<string> {
  try {
    const result = await api.fetchUrlContent(sourceRef.trim());
    if (result.error) return `[Failed to fetch URL content: ${result.error}]`;
    const content = result.content;
    return content.length > 100000 ? content.slice(0, 100000) + '\n\n[Content truncated at 100,000 characters]' : content;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'new-debate-dialog', level: 'error', message: 'failed to fetch URL content for debate source', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return `[Failed to fetch URL content: ${err}]`;
  }
}

function buildCreationWeights(confrontationRounds: number, argumentationRounds: number, concludingRounds: number) {
  try {
    const w = loadProvisionalWeights();
    const p = w.pacing_presets?.moderate;
    return {
      pacing: 'moderate',
      maxTotalRounds: p?.maxTotalRounds,
      argumentationExit: p?.argumentationExit,
      concludingExit: p?.concludingExit,
      phase_bounds: w.phase_bounds,
      overrides: { confrontation: confrontationRounds, argumentation: argumentationRounds, concluding: concludingRounds },
    };
  } catch { /* telemetry — silent by design */ return null; }
}
// t/3958: extracted out of NewDebateDialog/DebateSettingsDialog so their own branch count (ESLint complexity-budget, t/3821) doesn't absorb the seat-tag refusal logic.
function computeCanStart(
  hasSource: boolean,
  selectedSize: number,
  activeModelHasKey: boolean,
  seatTagIssue: unknown,
  modelMissing = false,
): boolean {
  return hasSource && selectedSize >= 1 && activeModelHasKey && !seatTagIssue && !modelMissing;
}

function renderSeatTagIssueBanner(
  startError: string | null,
  seatTagIssue: ReturnType<typeof seatTagRefusal>,
  className: string,
) {
  return !startError && seatTagIssue
    ? <div className={className} role="alert">{seatTagIssueMessage(seatTagIssue)} — change the tag or mode for that seat.</div>
    : null;
}

/** What the dialog opens with: a source adder (Home, t/1491), a filled background (a policy, t/3304), or neither. */
function seedBackgroundAndAdder(background = '', sourceType?: 'document' | 'url'): { background: string; adder: 'none' | 'background' | 'source' } {
  if (sourceType) return { background, adder: 'source' };
  return { background, adder: background ? 'background' : 'none' };
}

/** The debate exists: tell the opener first (t/3304), then close. */
function closeAfterCreate(onClose: () => void, onCreated?: () => void): void {
  onCreated?.();
  onClose();
}

function buildDebateSourceArgs(sourceType: DebateSourceType, sourceRef: string, finalContent: string, policyId = ''): { sourceTypeArg: DebateSourceType; sourceRefArg: string; contentArg: string } {
  return {
    sourceTypeArg: sourceType === 'other' ? 'topic' : sourceType,
    sourceRefArg: sourceType === 'topic' || sourceType === 'other' ? policyId : sourceRef.trim(),
    contentArg: sourceType === 'topic' || sourceType === 'other' ? '' : finalContent,
  };
}

function buildDebateCreatedData(p: {
  id: string; sourceType: DebateSourceType; povers: SpeakerId[]; userIsPover: boolean;
  effectiveModel: string; protocolId: string; temperature: number; audience: DebateAudience;
  stepMode: boolean;
  stageModels: { brief: string; plan: string; cite: string };
  creationWeights: ReturnType<typeof buildCreationWeights>;
}): Record<string, unknown> {
  return { debate_id: p.id, source_type: p.sourceType, povers: p.povers, user_is_pover: p.userIsPover, model: p.effectiveModel, protocol: p.protocolId, temperature: p.temperature, audience: p.audience || null, adaptive_staging: true, step_mode: p.stepMode || undefined, stage_models: (p.stageModels.brief || p.stageModels.plan || p.stageModels.cite) ? p.stageModels : undefined, ...p.creationWeights && { adaptive_config: p.creationWeights } };
}

function computeActiveModel(freeTier: boolean, tierInfo: TierInfo | null, useCustomModel: boolean, customModel: string, globalModel: string): string {
  return freeTier && tierInfo?.pinnedModel ? tierInfo.pinnedModel : (useCustomModel ? customModel : globalModel);
}

function computeActiveModelHasKey(hasApiKey: Record<string, boolean>, activeModelBackend: string, freeTier: boolean, tierInfo: TierInfo | null): boolean {
  return activeModelBackend === 'ollama' || hasApiKey[activeModelBackend] !== false || (freeTier && tierInfo!.allowedBackends.includes(activeModelBackend)); // Ollama needs no key
}

// ── Preset system (Screen A — t/2199) ────────────────────────────────────────

type BuiltInPresetId = 'quick' | 'deep' | 'socratic';
type PresetId = BuiltInPresetId | 'custom';

// Exported so other debate-creation surfaces (e.g. SituationDebatePanel, t/3928) can reuse
// the same per-phase round bounds instead of maintaining a second copy of the numbers —
// the PI's "mirror the normal path" decision (t/3882#4) only holds if there's one source.
export const PRESET_DEFAULTS: Record<BuiltInPresetId, {
  protocolId: string; dialecticalStyle: DialecticalStyle;
  confrontationRounds: number; argumentationRounds: number; concludingRounds: number;
  stepMode: boolean;
}> = {
  quick:    { protocolId: 'structured',   dialecticalStyle: 'adversarial',  confrontationRounds: 1, argumentationRounds: 1, concludingRounds: 1, stepMode: false },
  deep:     { protocolId: 'deliberation', dialecticalStyle: 'deliberative', confrontationRounds: 1, argumentationRounds: 3, concludingRounds: 1, stepMode: false },
  socratic: { protocolId: 'socratic',     dialecticalStyle: 'integrative',  confrontationRounds: 2, argumentationRounds: 4, concludingRounds: 2, stepMode: true  },
};

// t/1173: the summary names every phase (opening + argument + closing, as in PRESET_DEFAULTS). The old
// '~4 / ~12 / ~20 min' estimates were wrong (a Quick take staging run took 46 min), so only Quick take shows a
// time, '30 minutes or more' (TL p/10#553: true even for a 46-minute run); Deep dive and Socratic say 'longer than a
// Quick take' (TL p/10#556), a relative claim with no number we cannot back. estimatedMinutes stays optional.
const SCREEN_A_PRESETS: { id: BuiltInPresetId; label: string; summary: string; estimatedMinutes?: number }[] = [
  { id: 'quick',    label: 'Quick take', summary: 'Each voice speaks 4 times: an opening and 3 rounds · 30 minutes or more' },
  { id: 'deep',     label: 'Deep dive',  summary: 'Each voice speaks up to 6 times: an opening and up to 5 rounds · longer than a Quick take' },
  { id: 'socratic', label: 'Socratic',   summary: 'Step-by-step questioning: 2 openings, 4 rounds, 2 closings · longer than a Quick take' },
];

function countSettingsDiff(
  preset: BuiltInPresetId,
  protocolId: string, dialecticalStyle: DialecticalStyle,
  confrontationRounds: number, argumentationRounds: number, concludingRounds: number,
  stepMode: boolean,
): number {
  const p = PRESET_DEFAULTS[preset];
  let diff = 0;
  if (protocolId !== p.protocolId) diff++;
  if (dialecticalStyle !== p.dialecticalStyle) diff++;
  if (confrontationRounds !== p.confrontationRounds) diff++;
  if (argumentationRounds !== p.argumentationRounds) diff++;
  if (concludingRounds !== p.concludingRounds) diff++;
  if (stepMode !== p.stepMode) diff++;
  return diff;
}


function PresetCards({ basePreset, isCustom, isAnonymous, onSelect: selectPreset }: {
  basePreset: BuiltInPresetId; isCustom: boolean; isAnonymous: boolean; onSelect: (id: BuiltInPresetId) => void;
}) {
  const activeId: PresetId = isCustom ? 'custom' : basePreset;
  // t/725: an anonymous visitor can't pick Deep dive or Socratic; the cards stay visible, aria-disabled and focusable.
  const onSelect = (id: BuiltInPresetId) => { if (!isAnonLockedPreset(isAnonymous, id)) selectPreset(id); };
  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      onSelect(SCREEN_A_PRESETS[(idx + 1) % SCREEN_A_PRESETS.length].id);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      onSelect(SCREEN_A_PRESETS[(idx - 1 + SCREEN_A_PRESETS.length) % SCREEN_A_PRESETS.length].id);
    }
  };
  return (
    <div className="ndd-preset-group" role="radiogroup" aria-label="Debate preset">
      {SCREEN_A_PRESETS.map((p, idx) => {
        const isSelected = activeId === p.id;
        return (
          <div
            key={p.id}
            className={`ndd-preset-card${isSelected && !isCustom ? ' ndd-preset-card--selected' : ''}${isAnonLockedPreset(isAnonymous, p.id) ? ' ndd-preset-card--locked' : ''}`}
            role="radio"
            aria-disabled={isAnonLockedPreset(isAnonymous, p.id) || undefined}
            aria-checked={isSelected && !isCustom}
            tabIndex={isSelected && !isCustom ? 0 : -1}
            onClick={() => onSelect(p.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            <div className="ndd-preset-card-header">
              {isSelected && !isCustom && <span className="ndd-preset-check" aria-hidden="true">✓</span>}
              <span className="ndd-preset-label">{p.label}</span>
            </div>
            <span className="ndd-preset-summary">{p.summary}</span>
            {isAnonLockedPreset(isAnonymous, p.id)
              ? <LockedPresetTime />
              : p.estimatedMinutes !== undefined && <span className="ndd-preset-time">~{p.estimatedMinutes} min</span>}
          </div>
        );
      })}
      {isCustom && (
        <div
          className="ndd-preset-card ndd-preset-card--selected ndd-preset-card--custom"
          role="radio"
          aria-checked={true}
          tabIndex={0}
        >
          <div className="ndd-preset-card-header">
            <span className="ndd-preset-check" aria-hidden="true">✓</span>
            <span className="ndd-preset-label">Custom</span>
          </div>
          <span className="ndd-preset-summary">
            Based on {SCREEN_A_PRESETS.find(p => p.id === basePreset)?.label ?? 'Quick take'}
          </span>
        </div>
      )}
    </div>
  );
}

/** t/3936: draft calls run at a fixed temperature, so none is saved on a draft to be shown as if it applied. */
const savedTemperature = (drafting: boolean, chosen: number): number | undefined => (drafting ? undefined : chosen);

// ── Screen B — DebateSettingsDialog (t/2201) ─────────────────────────────────

type SettingsSection = 'format' | 'voices' | 'model' | 'sourcing' | 'material';

// t/4717 (PI): "Model & providers" moved to last, below "Source material" — panels are
// selected by id (openSettings('model'), the activeSection switch below), so this reorder
// changes only the sidebar's display/tab order, nothing else.
const SETTINGS_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: 'format',   label: 'Format & pacing' },
  { id: 'voices',   label: 'Voices & audience' },
  { id: 'sourcing', label: 'Argument sourcing' },
  { id: 'material', label: 'Source material' },
  { id: 'model',    label: 'Model & providers' },
];

interface SettingsApply {
  selected: Set<SpeakerId>;
  userIsPover: boolean;
  audience: DebateAudience;
  protocolId: string;
  dialecticalStyle: DialecticalStyle;
  confrontationRounds: number;
  argumentationRounds: number;
  concludingRounds: number;
  stepMode: boolean;
  excludeGreatestHits: boolean;
  narrativeVoicing: boolean;
  useCustomModel: boolean;
  customModel: string;
  temperature: number;
  titleOverride: string;
  background: string; seatTags: Partial<Record<SpeakerId, SeatTag>>;
}

interface DebateSettingsProps {
  initialSection?: SettingsSection;
  isAnonymous: boolean;
  basePreset: BuiltInPresetId;
  // Voices & audience
  selected: Set<SpeakerId>;
  userIsPover: boolean;
  audience: DebateAudience;
  // Format & pacing
  protocolId: string;
  dialecticalStyle: DialecticalStyle;
  confrontationRounds: number;
  argumentationRounds: number;
  concludingRounds: number;
  stepMode: boolean;
  narrativeVoicing: boolean;
  // Model (t/4773: a single ModelPicker; tier and multi-provider controls removed)
  customModel: string;
  temperature: number;
  /** t/3936: a draft runs at the temperature it was tested at, so there is nothing to choose. */
  fixedTemperature: boolean;
  globalModel: string;
  // Argument sourcing
  excludeGreatestHits: boolean;
  // Source material
  titleOverride: string;
  background: string; seatTags: Partial<Record<SpeakerId, SeatTag>>; // POV tags (t/3958)
  // Callbacks
  onApply: (changes: SettingsApply) => void;
  onClose: () => void;
  onSaveAsPreset: (name: string, settings: SettingsApply) => void;
}

type PresetDef = typeof PRESET_DEFAULTS[BuiltInPresetId];
type SectionDiffState = {
  seatKeys: readonly SeatKey[];
  protocolId: string; dialecticalStyle: DialecticalStyle;
  confrontationRounds: number; argumentationRounds: number; concludingRounds: number;
  stepMode: boolean; narrativeVoicing: boolean; useCustomModel: boolean; temperature: number;
  selected: Set<SpeakerId>; userIsPover: boolean; audience: DebateAudience;
  excludeGreatestHits: boolean; titleOverride: string; background: string;
};

function fmtDiff(p: PresetDef, s: SectionDiffState): boolean {
  return s.protocolId !== p.protocolId || s.dialecticalStyle !== p.dialecticalStyle ||
    s.confrontationRounds !== p.confrontationRounds || s.argumentationRounds !== p.argumentationRounds ||
    s.concludingRounds !== p.concludingRounds || s.stepMode !== p.stepMode || s.narrativeVoicing;
}
function voicesDiff(s: SectionDiffState): boolean {
  return s.selected.size !== s.seatKeys.length || s.seatKeys.some(id => !s.selected.has(id)) ||
    s.userIsPover || s.audience !== DEFAULT_AUDIENCE;
}
function modelDiff(s: SectionDiffState): boolean {
  return s.useCustomModel || s.temperature !== DEFAULT_DEBATE_TEMPERATURE;
}
function materialDiff(s: SectionDiffState): boolean {
  return s.titleOverride !== '' || s.background !== '';
}

function sectionHasDiff(
  section: SettingsSection,
  preset: BuiltInPresetId,
  s: SectionDiffState,
): boolean {
  const p = PRESET_DEFAULTS[preset];
  switch (section) {
    case 'format':   return fmtDiff(p, s);
    case 'voices':   return voicesDiff(s);
    case 'model':    return modelDiff(s);
    case 'sourcing': return s.excludeGreatestHits;
    case 'material': return materialDiff(s);
  }
}

function SaveAsPresetModal({
  onSave,
  onCancel,
}: { onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  return (
    <div className="ndd-save-preset-overlay" onClick={onCancel}>
      <div className="ndd-save-preset-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal aria-label="Save preset">
        <h3 className="ndd-save-preset-title">Save as preset</h3>
        <input
          className="ndd-input"
          type="text"
          placeholder="Preset name"
          value={name}
          onChange={e => setName(e.target.value)}
          autoFocus
          onKeyDown={e => { if (e.key === 'Enter' && name.trim()) onSave(name.trim()); if (e.key === 'Escape') onCancel(); }}
          maxLength={60}
        />
        <div className="ndd-save-preset-actions">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!name.trim()} onClick={() => onSave(name.trim())}>Save</button>
        </div>
      </div>
    </div>
  );
}

// ── Section panel sub-components for DebateSettingsDialog (local/complexity-budget t/3821) ──

interface FormatPacingProps {
  /** t/725: rounds, protocol and step mode are fixed for an anonymous visitor. */
  isAnonymous: boolean;
  localProtocolId: string; setLocalProtocolId: (v: string) => void;
  localStyle: DialecticalStyle; setLocalStyle: (v: DialecticalStyle) => void;
  localConfrontation: number; setLocalConfrontation: (v: number) => void;
  localArgumentation: number; setLocalArgumentation: (v: number) => void;
  localConcluding: number; setLocalConcluding: (v: number) => void;
  localStepMode: boolean; setLocalStepMode: (v: boolean) => void;
  localNarrativeVoicing: boolean; setLocalNarrativeVoicing: (v: boolean) => void;
}
function FormatPacingSection({ isAnonymous, localProtocolId, setLocalProtocolId, localStyle, setLocalStyle, localConfrontation, setLocalConfrontation, localArgumentation, setLocalArgumentation, localConcluding, setLocalConcluding, localStepMode, setLocalStepMode, localNarrativeVoicing, setLocalNarrativeVoicing }: FormatPacingProps) {
  return (
    <>
      <h3 className="ndd-settings-section-title">Format &amp; pacing</h3>
      {isAnonymous && <AnonCustomiseNote />}
      <div className="ndd-settings-field">
        <label className="ndd-field-label" htmlFor="ndd-s-protocol">Protocol</label>
        <select id="ndd-s-protocol" className="ndd-input" value={localProtocolId} {...anonLockedProps(isAnonymous)} onChange={e => { if (!isAnonymous) setLocalProtocolId(e.target.value); }}>
          {DEBATE_PROTOCOLS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <p className="ndd-settings-field-hint">{DEBATE_PROTOCOLS.find(p => p.id === localProtocolId)?.description}</p>
      </div>
      <div className="ndd-settings-field">
        <label className="ndd-field-label">Dialectical style</label>
        <div className="ndd-style-options">
          {STYLE_PRESETS.map(s => (
            <label key={s.id} className={`ndd-style-option${localStyle === s.id ? ' active' : ''}`}>
              <input type="radio" name="ndd-style" value={s.id} checked={localStyle === s.id} onChange={() => setLocalStyle(s.id)} className="sr-only" />
              <span className="ndd-style-label">{s.label}</span>
              <span className="ndd-style-desc">{s.desc}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="ndd-settings-field">
        <label className="ndd-field-label">Max rounds per phase</label>
        <div className="ndd-rounds-grid">
          {([
            { label: 'Confrontation', value: localConfrontation, set: setLocalConfrontation, min: 1, max: 6 },
            { label: 'Argumentation', value: localArgumentation, set: setLocalArgumentation, min: 1, max: 10 },
            { label: 'Concluding',    value: localConcluding,    set: setLocalConcluding,    min: 1, max: 4 },
          ] as const).map(r => (
            <div key={r.label} className="ndd-rounds-field">
              <label className="ndd-rounds-label">{r.label}</label>
              <input type="number" className="ndd-input ndd-rounds-input" min={r.min} max={r.max} value={r.value} readOnly={isAnonymous} {...anonLockedProps(isAnonymous)}
                onChange={e => !isAnonymous && r.set(Math.min(r.max, Math.max(r.min, parseInt(e.target.value, 10) || r.min)))} />
            </div>
          ))}
        </div>
      </div>
      <SettingsToggleRow checked={localStepMode} onChange={v => { if (!isAnonymous) setLocalStepMode(v); }} locked={isAnonymous}
        name="Pause between phases" help="Wait for your input before each new debate phase" />
      <SettingsToggleRow checked={localNarrativeVoicing} onChange={setLocalNarrativeVoicing}
        name="Moderator voices each camp's story"
        help="Before the openings, the moderator retells what each camp fears losing and what history it carries. Experimental." />
    </>
  );
}

interface VoicesAudienceProps {
  isSocratic: boolean;
  localSelected: Set<SpeakerId>; setLocalSelected: Dispatch<SetStateAction<Set<SpeakerId>>>;
  toggleDebater: (id: SpeakerId) => void;
  localSeatTags: Partial<Record<SpeakerId, SeatTag>>; setLocalSeatTags: Dispatch<SetStateAction<Partial<Record<SpeakerId, SeatTag>>>>;
  povTagRegistry: ReturnType<typeof registryOrNull>;
  localUserIsPover: boolean; setLocalUserIsPover: Dispatch<SetStateAction<boolean>>;
  localAudience: DebateAudience; setLocalAudience: (v: DebateAudience) => void;
  localSeatTagIssue: ReturnType<typeof seatTagRefusal>;
  /** t/4002: a draft test reads no audience. */
  hideAudience?: boolean;
}
function VoicesAudienceSection({ isSocratic, localSelected, setLocalSelected, toggleDebater, localSeatTags, setLocalSeatTags, povTagRegistry, localUserIsPover, setLocalUserIsPover, localAudience, setLocalAudience, localSeatTagIssue, hideAudience }: VoicesAudienceProps) {
  const speakerCamp = useSpeakerCamp();
  const aiTopic = useIsAiTopic();
  const seats = useTopicSeats();
  return (
    <>
      <h3 className="ndd-settings-section-title">Voices &amp; audience</h3>
      <label className="ndd-field-label">Debaters</label>
      {isSocratic && <p className="ndd-settings-field-hint">Socratic elenchus examines one interlocutor. Select one perspective.</p>}
      <div className="ndd-settings-debaters">
        {seats.map(({ key: id, label }) => {
          const camp = speakerCamp(id);
          const sel = localSelected.has(id);
          const tagLabel = seatTagLabel(id, localSeatTags[id], povTagRegistry);
          return (
            <div key={id} className="ndd-settings-debater-group">
              <label className={`ndd-settings-debater-row${isSocratic && !sel ? ' ndd-settings-debater-row--dim' : ''}`}>
                <input type="checkbox" checked={sel} onChange={() => isSocratic ? setLocalSelected(new Set([id])) : toggleDebater(id)} />
                <span className="ndd-debater-chip" data-camp={camp}>
                  <span className="ndd-debater-chip-icon" aria-hidden="true"><CampGlyph camp={camp!} size={12} /></span>
                  {label}{tagLabel && ` · ${tagLabel}`}
                </span>
                <span className="ndd-step-help" style={{ margin: 0 }}>{debaterLine(id, aiTopic)}</span>
              </label>
              {/* t/1393: outside the <label>, so opening the profile never toggles the choice. */}
              <ProfileLink pov={id} seatTag={localSeatTags[id]?.pov_tag} />
              {sel && (
                <SeatTagPicker pov={id} povNodes={campFile(useTaxonomyStore.getState(), id)?.nodes ?? []} registry={povTagRegistry}
                  seatTag={localSeatTags[id]}
                  onChange={t => setLocalSeatTags(p => { const n = { ...p }; if (t) n[id] = t; else delete n[id]; return n; })} />
              )}
            </div>
          );
        })}
        <label className="ndd-settings-debater-row">
          <input type="checkbox" checked={localUserIsPover} disabled={isSocratic} onChange={() => setLocalUserIsPover(v => !v)} />
          <span className="ndd-debater-chip ndd-debater-chip--user"><span className="ndd-debater-chip-icon" aria-hidden="true"><User size={12} /></span>You</span>
          <span className="ndd-step-help" style={{ margin: 0 }}>Argue a position yourself</span>
        </label>
      </div>
      {localSelected.size < 1 && <div className="ndd-hint-error">Select at least 1 perspective</div>}
      {renderSeatTagIssueBanner(null, localSeatTagIssue, 'ndd-hint-error')}
      {!hideAudience && (
        <div className="ndd-settings-audience-select">
          <label className="ndd-field-label" htmlFor="ndd-settings-audience">Written for</label>
          <select id="ndd-settings-audience" className="ndd-input" value={localAudience} onChange={e => setLocalAudience(e.target.value as DebateAudience)}>
            {DEBATE_AUDIENCES.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </div>
      )}
    </>
  );
}

interface ModelProvidersProps {
  localCustomFamily: AIBackend; setLocalCustomFamily: (v: AIBackend) => void;
  localCustomModel: string; setLocalCustomModel: (v: string) => void;
  localTemperature: number; setLocalTemperature: (v: number) => void;
  fixedTemperature: boolean;
  globalModel: string;
}
// t/4773 AC1 (Design, p/376#141): the picker is always shown — no "Custom model" gate. The
// global default is marked "(default)"; choosing any other model is what makes it custom.
function ModelProvidersSection({ localCustomFamily, setLocalCustomFamily, localCustomModel, setLocalCustomModel, localTemperature, setLocalTemperature, fixedTemperature, globalModel }: ModelProvidersProps) {
  return (
    <>
      <h3 className="ndd-settings-section-title">Model &amp; providers</h3>
      <ModelPicker
        idPrefix="ndd-model"
        family={localCustomFamily}
        model={localCustomModel}
        onFamilyChange={setLocalCustomFamily}
        onModelChange={setLocalCustomModel}
        defaultModelId={globalModel}
        temperature={fixedTemperature ? undefined : { value: localTemperature, onChange: setLocalTemperature }}
        structuredNote="debate"
      />
    </>
  );
}

function ArgumentSourcingSection({ localExcludeGreatestHits, setLocalExcludeGreatestHits }: { localExcludeGreatestHits: boolean; setLocalExcludeGreatestHits: (v: boolean) => void }) {
  return (
    <>
      <h3 className="ndd-settings-section-title">Argument sourcing</h3>
      <SettingsToggleRow checked={localExcludeGreatestHits} onChange={setLocalExcludeGreatestHits}
        name="Exclude well-tested nodes"
        help="Skip well-tested taxonomy nodes and the curated greatest-hits list, and favor untested or only-cited nodes, so the debate stress-tests under-examined arguments" />
    </>
  );
}

function SourceMaterialSection({ localTitleOverride, setLocalTitleOverride, localBackground, setLocalBackground }: { localTitleOverride: string; setLocalTitleOverride: (v: string) => void; localBackground: string; setLocalBackground: (v: string) => void }) {
  return (
    <>
      <h3 className="ndd-settings-section-title">Source material</h3>
      <div className="ndd-settings-field">
        <label className="ndd-field-label" htmlFor="ndd-s-title-override">Title override</label>
        <input id="ndd-s-title-override" className="ndd-input" type="text" placeholder="Leave blank to auto-generate from topic" value={localTitleOverride} onChange={e => setLocalTitleOverride(e.target.value)} maxLength={120} />
        <p className="ndd-settings-field-hint">Overrides the generated title if set.</p>
      </div>
      <div className="ndd-settings-field">
        <label className="ndd-field-label" htmlFor="ndd-s-background">Background context</label>
        <AutoGrowTextarea id="ndd-s-background" className="ndd-adder-textarea" value={localBackground} onChange={e => setLocalBackground(e.target.value)} rows={4} placeholder="Additional context for the debaters…" />
      </div>
    </>
  );
}

interface RenderSectionArgs {
  activeSection: SettingsSection;
  formatProps: FormatPacingProps;
  voicesProps: VoicesAudienceProps;
  modelProps: ModelProvidersProps;
  sourcingProps: { localExcludeGreatestHits: boolean; setLocalExcludeGreatestHits: (v: boolean) => void };
  materialProps: { localTitleOverride: string; setLocalTitleOverride: (v: string) => void; localBackground: string; setLocalBackground: (v: string) => void };
}
function renderSettingsSection({ activeSection, formatProps, voicesProps, modelProps, sourcingProps, materialProps }: RenderSectionArgs): ReactNode {
  switch (activeSection) {
    case 'format':   return <FormatPacingSection {...formatProps} />;
    case 'voices':   return <VoicesAudienceSection {...voicesProps} />;
    case 'model':    return <ModelProvidersSection {...modelProps} />;
    case 'sourcing': return <ArgumentSourcingSection {...sourcingProps} />;
    case 'material': return <SourceMaterialSection {...materialProps} />;
  }
}

function DebateSettingsDialog({
  initialSection = 'format',
  isAnonymous,
  basePreset,
  selected: initSelected,
  userIsPover: initUserIsPover,
  audience: initAudience,
  protocolId: initProtocolId,
  dialecticalStyle: initDialecticalStyle,
  confrontationRounds: initConfrontationRounds,
  argumentationRounds: initArgumentationRounds,
  concludingRounds: initConcludingRounds,
  stepMode: initStepMode,
  narrativeVoicing: initNarrativeVoicing,
  customModel: initCustomModel,
  temperature: initTemperature,
  fixedTemperature,
  globalModel,
  excludeGreatestHits: initExcludeGreatestHits,
  titleOverride: initTitleOverride,
  background: initBackground, seatTags: initSeatTags,
  onApply,
  onClose,
  onSaveAsPreset,
}: DebateSettingsProps) {
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection);
  // Voices
  const [localSelected, setLocalSelected] = useState(() => new Set(initSelected));
  const [localSeatTags, setLocalSeatTags] = useState(initSeatTags);
  const povTagRegistry = useTagRegistry();
  const [localUserIsPover, setLocalUserIsPover] = useState(initUserIsPover);
  const [localAudience, setLocalAudience] = useState(initAudience);
  // Format
  const [localProtocolId, setLocalProtocolId] = useState(initProtocolId);
  const [localStyle, setLocalStyle] = useState(initDialecticalStyle);
  const [localConfrontation, setLocalConfrontation] = useState(initConfrontationRounds);
  const [localArgumentation, setLocalArgumentation] = useState(initArgumentationRounds);
  const [localConcluding, setLocalConcluding] = useState(initConcludingRounds);
  const [localStepMode, setLocalStepMode] = useState(initStepMode);
  const [localNarrativeVoicing, setLocalNarrativeVoicing] = useState(initNarrativeVoicing);
  // Model. "Custom" is derived, not stored: picking any model other than the global default
  // is what makes it custom, so a separate flag would drift from what's shown (t/4773).
  const [localCustomModel, setLocalCustomModel] = useState(initCustomModel);
  const [localCustomFamily, setLocalCustomFamily] = useState<AIBackend>(() => backendForModelWithFallback(initCustomModel));
  const localUseCustomModel = localCustomModel !== globalModel;
  const [localTemperature, setLocalTemperature] = useState(initTemperature);
  // Sourcing
  const [localExcludeGreatestHits, setLocalExcludeGreatestHits] = useState(initExcludeGreatestHits);
  // Material
  const [localTitleOverride, setLocalTitleOverride] = useState(initTitleOverride);
  const [localBackground, setLocalBackground] = useState(initBackground);
  // Save as preset modal
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [mobileSubView, setMobileSubView] = useState<SettingsSection | null>(null);
  const isMobile = useMediaQuery('(max-width: 640px)');

  // Restore focus to the triggering element when Screen B closes
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => { prev?.focus(); };
  }, []);

  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true);

  // Escape → close without applying
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const seatKeys = useSeatKeys();
  const currentSettings = useMemo<Parameters<typeof sectionHasDiff>[2]>(() => ({
    seatKeys,
    protocolId: localProtocolId, dialecticalStyle: localStyle,
    confrontationRounds: localConfrontation, argumentationRounds: localArgumentation,
    concludingRounds: localConcluding, stepMode: localStepMode, narrativeVoicing: localNarrativeVoicing,
    useCustomModel: localUseCustomModel, temperature: localTemperature, selected: localSelected,
    userIsPover: localUserIsPover, audience: localAudience,
    excludeGreatestHits: localExcludeGreatestHits,
    titleOverride: localTitleOverride, background: localBackground,
  }), [
    localProtocolId, localStyle, localConfrontation, localArgumentation, localConcluding,
    localStepMode, localNarrativeVoicing, localUseCustomModel, localTemperature, localSelected,
    localUserIsPover, localAudience, localExcludeGreatestHits, localTitleOverride, localBackground,
  ]);

  const toggleDebater = (id: SpeakerId) => {
    setLocalSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const buildApply = (): SettingsApply => ({
    selected: localSelected, userIsPover: localUserIsPover, audience: localAudience,
    protocolId: localProtocolId, dialecticalStyle: localStyle,
    confrontationRounds: localConfrontation, argumentationRounds: localArgumentation,
    concludingRounds: localConcluding, stepMode: localStepMode, narrativeVoicing: localNarrativeVoicing,
    useCustomModel: localUseCustomModel, customModel: localCustomModel, temperature: localTemperature,
    excludeGreatestHits: localExcludeGreatestHits,
    titleOverride: localTitleOverride, background: localBackground, seatTags: localSeatTags,
  });

  const handleReset = () => {
    const p = PRESET_DEFAULTS[basePreset];
    setLocalSelected(new Set<SpeakerId>(p.protocolId === 'socratic' ? [seatKeys[0]] : seatKeys));
    setLocalUserIsPover(false);
    setLocalAudience(DEFAULT_AUDIENCE);
    setLocalProtocolId(p.protocolId);
    setLocalStyle(p.dialecticalStyle);
    setLocalConfrontation(p.confrontationRounds);
    setLocalArgumentation(p.argumentationRounds);
    setLocalConcluding(p.concludingRounds);
    setLocalStepMode(p.stepMode);
    setLocalNarrativeVoicing(false);
    setLocalCustomModel(globalModel);
    setLocalCustomFamily(backendForModelWithFallback(globalModel));
    setLocalTemperature(DEFAULT_DEBATE_TEMPERATURE);
    setLocalExcludeGreatestHits(false);
    setLocalTitleOverride('');
    setLocalBackground(''); setLocalSeatTags({});
  };

  const handleSaveAsPreset = (name: string) => {
    onSaveAsPreset(name, buildApply());
    setShowSaveModal(false);
  };

  const localSeatTagIssue = [...localSelected]
    .map(id => seatTagRefusal(campFile(useTaxonomyStore.getState(), id)?.nodes ?? [], localSeatTags[id]))
    .find(Boolean);
  const canApply = localSelected.size >= 1 && !localSeatTagIssue;
  const isSocratic = localProtocolId === 'socratic';
  return (
    <div className="ndd-settings-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        className="ndd-settings-dialog"
        role="dialog"
        aria-modal
        aria-labelledby="ndd-settings-title"
        onClick={e => e.stopPropagation()}
      >
        <div className="ndd-settings-header">
          <h2 className="ndd-settings-title" id="ndd-settings-title">Debate settings</h2>
          <button type="button" className="ndd-close-btn" onClick={onClose} aria-label="Close settings">&times;</button>
        </div>

        <div className="ndd-settings-layout">
          <nav className={`ndd-settings-nav${isMobile && mobileSubView !== null ? ' ndd-hidden' : ''}`} aria-label="Settings sections">
            {SETTINGS_SECTIONS.map(s => (
              <button
                key={s.id}
                type="button"
                className={`ndd-settings-nav-item${activeSection === s.id && !isMobile ? ' active' : ''}`}
                onClick={() => { setActiveSection(s.id); if (isMobile) setMobileSubView(s.id); }}
              >
                {s.label}
                {sectionHasDiff(s.id, basePreset, currentSettings) && (
                  <span className="ndd-nav-dot" aria-label="modified" />
                )}
              </button>
            ))}
          </nav>

          <div className={`ndd-settings-body${isMobile && mobileSubView === null ? ' ndd-hidden' : ''}`}>
            {isMobile && mobileSubView !== null && (
              <button type="button" className="ndd-mobile-back-btn" onClick={() => setMobileSubView(null)} aria-label="Back to sections">
                ← Back
              </button>
            )}
            {renderSettingsSection({
              activeSection,
              formatProps: { isAnonymous, localProtocolId, setLocalProtocolId, localStyle, setLocalStyle, localConfrontation, setLocalConfrontation, localArgumentation, setLocalArgumentation, localConcluding, setLocalConcluding, localStepMode, setLocalStepMode, localNarrativeVoicing, setLocalNarrativeVoicing },
              voicesProps: { isSocratic: isSocratic && !fixedTemperature, hideAudience: fixedTemperature, localSelected, setLocalSelected, toggleDebater, localSeatTags, setLocalSeatTags, povTagRegistry, localUserIsPover, setLocalUserIsPover, localAudience, setLocalAudience, localSeatTagIssue },
              modelProps: { localCustomFamily, setLocalCustomFamily, localCustomModel, setLocalCustomModel, localTemperature, setLocalTemperature, fixedTemperature, globalModel },
              sourcingProps: { localExcludeGreatestHits, setLocalExcludeGreatestHits },
              materialProps: { localTitleOverride, setLocalTitleOverride, localBackground, setLocalBackground },
            })}
          </div>
        </div>

        <div className="ndd-settings-footer">
          <button type="button" className="btn ndd-reset-btn" onClick={handleReset}>Reset to preset</button>
          <button type="button" className="btn ndd-save-preset-btn" onClick={() => setShowSaveModal(true)}>Save as preset…</button>
          <div className="ndd-settings-footer-right">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canApply}
              onClick={() => onApply(buildApply())}
            >
              Apply
            </button>
          </div>
        </div>
      </div>

      {showSaveModal && (
        <SaveAsPresetModal onSave={handleSaveAsPreset} onCancel={() => setShowSaveModal(false)} />
      )}
    </div>
  );
}

// ── handleStart helpers (local/complexity-budget t/3821) ─────────────────────

function validateDebateStart(
  canStart: boolean,
  creating: boolean,
  isAnonymous: boolean,
  activeAdder: 'none' | 'background' | 'source',
  sourceType: DebateSourceType,
): 'blocked' | 'sign-in' | null {
  if (!canStart || creating) return 'blocked';
  if (isAnonymous && activeAdder === 'source' && sourceType === 'url') return 'sign-in';
  return null;
}

async function resolveFinalTopic(
  activeAdder: 'none' | 'background' | 'source',
  sourceType: DebateSourceType,
  sourceRef: string,
  fileName: string,
  sourceContent: string,
  topic: string,
): Promise<{ finalTopic: string; finalContent: string }> {
  let finalTopic = topic.trim();
  let finalContent = sourceContent;
  if (activeAdder === 'source' && sourceType === 'url') {
    if (!finalTopic) finalTopic = `Discuss: ${sourceRef.trim()}`;
    finalContent = await fetchDebateUrlContent(sourceRef);
  }
  if (activeAdder === 'source' && sourceType === 'document' && !finalTopic) {
    finalTopic = `Discuss: ${fileName}`;
  }
  return { finalTopic, finalContent };
}

function resolvePovers(selected: Set<SpeakerId>, userIsPover: boolean): SpeakerId[] {
  const povers = Array.from(selected);
  if (userIsPover && !povers.includes('user')) povers.push('user');
  return povers;
}

// ── DebateBodyContent — body of Screen A (local/complexity-budget t/3821) ────

interface DepthAndAudienceProps {
  basePreset: BuiltInPresetId;
  isCustom: boolean;
  quickOnly: boolean;
  anonDebatesOff: boolean;
  onPreset: (id: BuiltInPresetId) => void;
  audience: DebateAudience;
  onAudience: (v: DebateAudience) => void;
}
function DepthAndAudience({ basePreset, isCustom, quickOnly, anonDebatesOff, onPreset, audience, onAudience }: DepthAndAudienceProps) {
  return (
    <>
      <PresetCards basePreset={basePreset} isCustom={isCustom} isAnonymous={quickOnly} onSelect={onPreset} />
      {/* t/961 (Design p/25#353): with anonymous debates off the off-line is the only message; this note would promise Quick take. */}
      {quickOnly && !anonDebatesOff && <AnonPresetNote />}

      <div className="ndd-field-row">
        <label className="ndd-field-label ndd-audience-label" htmlFor="ndd-audience">Written for</label>
        <select id="ndd-audience" className="ndd-input ndd-audience-select" value={audience} onChange={e => onAudience(e.target.value as DebateAudience)}>
          {DEBATE_AUDIENCES.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
      </div>
    </>
  );
}

interface DebateBodyContentProps {
  companies: DraftCompanies | null;
  /** t/4019: a draft and no key for any company. */
  noKey: boolean;
  /** t/961: anonymous debates are switched off; the preset note that promises Quick take is hidden. */
  anonDebatesOff: boolean;
  topic: string; setTopic: (v: string) => void;
  activeAdder: 'none' | 'background' | 'source'; setActiveAdder: (v: 'none' | 'background' | 'source') => void;
  sourceType: DebateSourceType; setSourceType: (v: DebateSourceType) => void;
  sourceRef: string; setSourceRef: (v: string) => void;
  fileName: string;
  isAnonymous: boolean;
  /** t/725, t/3698: only Quick take may run (a visitor, or a signed-in user on our free key). */
  quickOnly: boolean;
  background: string; setBackground: (v: string) => void;
  selected: Set<SpeakerId>; userIsPover: boolean;
  seatTags: Partial<Record<SpeakerId, SeatTag>>; povTagRegistry: ReturnType<typeof registryOrNull>;
  audience: DebateAudience; handleAudienceChange: (v: DebateAudience) => void;
  basePreset: BuiltInPresetId; isCustom: boolean; handlePresetSelect: (id: BuiltInPresetId) => void;
  openSettings: (section: SettingsSection) => void;
  handlePickFile: () => void; handleRevertToTopic: () => void; onUrlBlur: () => void;
  /** t/3772: Test my draft; its fields replace the topic and source block. */
  draft: NewDebateDraft;
}
function DebateBodyContent({ anonDebatesOff, topic, setTopic, activeAdder, setActiveAdder, sourceType, setSourceType, sourceRef, setSourceRef, fileName, isAnonymous, quickOnly, background, setBackground, selected, userIsPover, seatTags, povTagRegistry, audience, handleAudienceChange, basePreset, isCustom, handlePresetSelect, openSettings, handlePickFile, handleRevertToTopic, onUrlBlur, draft, companies, noKey }: DebateBodyContentProps) {
  const speakerCamp = useSpeakerCamp();
  const seats = useTopicSeats();
  return (
    <div className="ndd-dialog-body">
      {draft.drafting ? <DraftFields draft={draft} isAnonymous={isAnonymous} companies={companies} noKey={noKey} /> : activeAdder !== 'source' ? (
        <>
          <label className="ndd-field-label" htmlFor="ndd-topic">
            Topic <span className="ndd-required-mark" aria-hidden="true">*</span>
          </label>
          <AutoGrowTextarea id="ndd-topic" className="ndd-topic-primary" value={topic} onChange={e => setTopic(e.target.value)} rows={3} maxHeight={144} placeholder="What should the AI debate?" autoFocus aria-required="true" />
          <div className="ndd-source-links" role="group" aria-labelledby="ndd-source-links-hint">
            <span id="ndd-source-links-hint" className="ndd-source-links-hint">Or debate a source instead of a topic:</span>
            <button type="button" className="ndd-source-link" onClick={() => { setSourceType('document'); setActiveAdder('source'); }}>Attach a document</button>
            <button type="button" className="ndd-source-link"
              aria-disabled={isAnonymous || undefined}
              aria-describedby={isAnonymous ? 'ndd-url-signin-note' : undefined}
              onClick={() => { if (isAnonymous) return; setSourceType('url'); setActiveAdder('source'); }}>Use a URL</button>
            {isAnonymous && <span id="ndd-url-signin-note" className="ndd-source-links-note">(sign in to use URLs)</span>}
          </div>
        </>
      ) : (
        <>
          <label className="ndd-field-label">Source (replaces the topic)</label>
          <div className="ndd-adder-content">
            <div className="ndd-source-type-tabs">
              <button type="button" className={`ndd-source-tab${sourceType === 'document' ? ' active' : ''}`} onClick={() => setSourceType('document')}>Document</button>
              <button type="button" className={`ndd-source-tab${sourceType === 'url' ? ' active' : ''}`} onClick={() => !isAnonymous && setSourceType('url')} disabled={isAnonymous} title={isAnonymous ? 'Sign in to use URL sources' : undefined}>URL</button>
            </div>
            <p className="ndd-settings-field-hint">{sourceType === 'document' ? 'The debaters will argue over what this document claims.' : 'The debaters will argue over what this page claims.'}</p>
            {isAnonymous && (
              <p className="ndd-warning-text">
                URL fetching requires sign-in.{' '}
                <a href={pageAddress('/api/auth/fresh-login/github')}>Sign in with GitHub</a>{' or '}<a href={pageAddress('/api/auth/fresh-login/google')}>Google</a>.
              </p>
            )}
            {sourceType === 'document' && (
              <div className="ndd-file-pick-row">
                <button type="button" className="btn btn-sm" onClick={handlePickFile}>Pick file…</button>
                {fileName && <span className="ndd-file-name">{fileName}</span>}
              </div>
            )}
            {sourceType === 'url' && (
              <input type="url" className="ndd-input" value={sourceRef}
                onChange={e => { setSourceRef(e.target.value); if (!e.target.value) handleRevertToTopic(); }}
                onBlur={onUrlBlur}
                placeholder="https://…" autoFocus />
            )}
            <button type="button" className="ndd-adder-collapse" onClick={handleRevertToTopic}>← Use topic instead</button>
          </div>
        </>
      )}

      {/* t/4002 (Design): a draft test has no depth or audience, so neither is offered. */}
      {!draft.drafting && (
        <DepthAndAudience basePreset={basePreset} isCustom={isCustom} quickOnly={quickOnly} anonDebatesOff={anonDebatesOff} onPreset={handlePresetSelect} audience={audience} onAudience={handleAudienceChange} />
      )}

      <div className="ndd-voices-row">
        <div className="ndd-debater-chips" role="list" aria-label="Selected debaters">
          {seats.filter(({ key }) => selected.has(key)).map(({ key: id, label }) => {
            const camp = speakerCamp(id);
            const tagLabel = seatTagLabel(id, seatTags[id], povTagRegistry);
            return (
              <span key={id} className="ndd-debater-chip" data-camp={camp} role="listitem">
                <span className="ndd-debater-chip-icon" aria-hidden="true"><CampGlyph camp={camp!} size={12} /></span>
                {label}{tagLabel && ` · ${tagLabel}`}
              </span>
            );
          })}
          {userIsPover && <span className="ndd-debater-chip ndd-debater-chip--user" role="listitem"><span className="ndd-debater-chip-icon" aria-hidden="true"><User size={12} /></span>You</span>}
        </div>
        <button type="button" className="ndd-change-voices-btn" onClick={() => openSettings('voices')}>Change voices</button>
      </div>

      <div className="ndd-adders">
        {activeAdder !== 'background' ? (
          <button type="button" className="ndd-adder-btn" onClick={() => setActiveAdder('background')}>+ Add background context</button>
        ) : (
          <div className="ndd-adder-content">
            <label className="ndd-field-label" htmlFor="ndd-background">Background context</label>
            <AutoGrowTextarea id="ndd-background" className="ndd-adder-textarea" value={background}
              onChange={e => setBackground(e.target.value)}
              onBlur={() => { if (!background.trim()) setActiveAdder('none'); }}
              rows={3} placeholder="Additional context for the debaters…" autoFocus={!background} />
            {background && (
              <button type="button" className="ndd-adder-collapse" onClick={() => { setBackground(''); setActiveAdder('none'); }}>Remove</button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function DebateStartHint({ show, modelMissingLine, hasKey, tier }: { show: boolean; modelMissingLine?: string; hasKey: boolean; tier: TierInfo | null }) {
  if (!show) return null;
  if (modelMissingLine) return <p className="ndd-start-hint" role="status">{modelMissingLine}</p>;
  if (!hasKey && tier?.freeDebate?.reason === 'off') return <p className="ndd-start-hint" role="status"><OwnKeyLine line={OWN_KEY_DEBATE_LINES.off} /></p>; // t/3698
  return <p className="ndd-start-hint" role="status">No API key for this model — <button type="button" className="ndd-start-hint-link" onClick={() => useSettingsDialog.getState().open('apiKeys')}>add one in Settings</button></p>;
}

/** t/4002 (Design): for a draft nothing starts here; the passages are checked next. */
const startLabel = (drafting: boolean, busy: boolean): string => {
  if (drafting) return 'Next: check the passages';
  return busy ? 'Starting…' : 'Start debate';
};

/** Why Start is off, on hover. */
function startTitle(hasSource: boolean, blockedLine: string | null, hasKey: boolean, drafting: boolean): string | undefined {
  if (!hasSource) return drafting ? 'Add your draft to start' : 'Enter a topic to start';
  return blockedLine ?? (hasKey ? undefined : 'No API key configured');
}

// ── Main dialog ───────────────────────────────────────────────────────────────

export function NewDebateDialog({ onClose, initialTopic, initialPovers, initialAudience, initialSourceType, initialBackground, initialUse, policyId, onCreated }: NewDebateDialogProps) {
  const draft = useNewDebateDraft(initialUse);
  const { createDebate, loadDebate } = useDebateStore(
    useShallow(s => ({ createDebate: s.createDebate, loadDebate: s.loadDebate }))
  );
  const seatKeys = useSeatKeys();
  const seed = seedTopicAndPovers(initialTopic, initialPovers, seatKeys);

  // Topic / source
  const [topic, setTopic] = useState(seed.topic);
  const seeded = seedBackgroundAndAdder(initialBackground, initialSourceType);
  const [background, setBackground] = useState(seeded.background);
  const [sourceType, setSourceType] = useState<DebateSourceType>(initialSourceType ?? 'topic'); // t/1491: Home's Attach a document / Use a URL
  const [sourceRef, setSourceRef] = useState('');
  const [sourceContent, setSourceContent] = useState('');
  const [fileName, setFileName] = useState('');
  const [activeAdder, setActiveAdder] = useState<'none' | 'background' | 'source'>(seeded.adder);

  // Debaters
  const [selected, setSelected] = useState<Set<SpeakerId>>(seed.povers);
  const [userIsPover, setUserIsPover] = useState(false);
  const [seatTags, setSeatTags] = useState<Partial<Record<SpeakerId, SeatTag>>>({});
  const povTagRegistry = useTagRegistry();

  // Audience — persisted to localStorage
  const [audience, setAudience] = useState<DebateAudience>(() =>
    initialAudience ?? (localStorage.getItem(topicKey(LS_LAST_AUDIENCE)) as DebateAudience | null) ?? DEFAULT_AUDIENCE
  );

  // Preset system
  const [basePreset, setBasePreset] = useState<BuiltInPresetId>('quick');
  const [protocolId, setProtocolId] = useState(PRESET_DEFAULTS.quick.protocolId);
  const [dialecticalStyle, setDialecticalStyle] = useState<DialecticalStyle>(PRESET_DEFAULTS.quick.dialecticalStyle);
  const [confrontationRounds, setConfrontationRounds] = useState(PRESET_DEFAULTS.quick.confrontationRounds);
  const [argumentationRounds, setArgumentationRounds] = useState(PRESET_DEFAULTS.quick.argumentationRounds);
  const [concludingRounds, setConcludingRounds] = useState(PRESET_DEFAULTS.quick.concludingRounds);
  const [stepMode, setStepMode] = useState(PRESET_DEFAULTS.quick.stepMode);

  // Settings managed via Screen B
  const [temperature, setTemperature] = useState(DEFAULT_DEBATE_TEMPERATURE);
  const evaluatorModel = '';
  const [excludeGreatestHits, setExcludeGreatestHits] = useState(false);
  const [narrativeVoicing, setNarrativeVoicing] = useState(false);
  const stageModels: { brief: string; plan: string; cite: string } = { brief: '', plan: '', cite: '' };
  const [titleOverride, setTitleOverride] = useState('');

  // Model (global default; override via Screen B)
  const { geminiModel } = useTaxonomyStore();
  const globalModel = geminiModel;
  const [useCustomModel, setUseCustomModel] = useState(false);
  const [customModel, setCustomModel] = useState<string>(globalModel);

  // API key / tier (needed for canStart)
  const [hasApiKey, setHasApiKey] = useState<Record<string, boolean>>({});
  const { tier: tierInfo, loading: tierLoading, refresh: refreshTier } = useTierInfo();
  const access = draftAccess(tierInfo, tierLoading); // t/3859
  const freeTier = isFreeTier(tierInfo);
  const auth = useAuthStatus();
  const isAnonymous = auth?.anonymous === true;
  const anonDebatesOff = useAnonDebatesOff(); // t/961, t/968: the shared rule (hooks/useAnonDebatesOff.ts)
  const userProfile = useUserProfile();
  const { modalProps: geminiModalProps, checkAndShow: checkGeminiOnboarding } = useGeminiOnboarding();

  // Queue (overflow menu)
  const [queuedTopics, setQueuedTopics] = useState<{ text: string; sourceType: DebateSourceType; sourceRef: string; timestamp: string }[]>(() => {
    try { const raw = localStorage.getItem(topicKey(LS_TOPIC_QUEUE)); return raw ? JSON.parse(raw) : []; } catch { /* telemetry — silent by design */ return []; }
  });

  // UI state
  const [creating, setCreating] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [startRefusal, setStartRefusal] = useState<AnonRefusal | null>(null); // t/725
  const [showOverflow, setShowOverflow] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('voices');

  // t/4909: suspended while Screen B (DebateSettingsDialog) is open on top — it owns its own
  // trap/Escape (out of this ticket's `.dialog-overlay` scope; a different overlay class), and
  // Screen A's own Esc would otherwise fire during the keydown's bubble phase first.
  const { dialogRef, titleId } = useDialog({ onCancel: onClose, active: !showSettings, initialFocusRef: useUseFocus(initialUse) });

  const { freeKey, keyCheck, blocked: freeKeyBlocked, quickOnly } = useFreeKey(tierInfo, isAnonymous, refreshTier); // t/3698
  const settingsOpen = useSettingsDialog(s => s.isOpen); // t/4019: a key added from here is read when Settings closes
  useEffect(() => {
    void Promise.all(
      AI_BACKENDS.map(async (b) => {
        const has = await api.hasApiKey(b.value);
        return [b.value, has] as [string, boolean];
      }),
    ).then(results => setHasApiKey(Object.fromEntries(results)))
      .catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'new-debate-dialog', level: 'warn', message: 'hasApiKey check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
  }, [keyCheck, settingsOpen]);

  const activeModel = computeActiveModel(freeTier, tierInfo, useCustomModel, customModel, globalModel);
  const activeModelBackend = backendForModelWithFallback(activeModel);
  const activeModelHasKey = computeActiveModelHasKey(hasApiKey, activeModelBackend, freeTier, tierInfo);
  const ollamaGate = useSelectedModelMissing(activeModel); // t/1514: a saved Ollama model that is not on the server blocks Start

  // fallbackWarnings — computed but consumed by Screen B (t/2201); suppress lint
  const fallbackWarnings = useMemo(() => {
    const chain = FALLBACK_CHAINS[activeModel] ?? [];
    return chain.map(m => ({ model: m, backend: backendForModelWithFallback(m) })).filter(({ backend }) => hasApiKey[backend] === false).map(({ model, backend }) => `${model} (${backend})`);
  }, [activeModel, hasApiKey]);
  void fallbackWarnings;

  const settingsDiff = countSettingsDiff(basePreset, protocolId, dialecticalStyle, confrontationRounds, argumentationRounds, concludingRounds, stepMode);
  const isCustom = settingsDiff > 0;
  const diffCount = settingsDiff;

  const hasTopicOrSource = useMemo(() => {
    if (activeAdder === 'source') {
      return sourceType === 'document' ? sourceContent.length > 0 : sourceRef.trim().length > 0;
    }
    return topic.trim().length > 0;
  }, [activeAdder, sourceType, sourceContent, sourceRef, topic]);
  const hasSource = draft.drafting ? draft.hasDraft : hasTopicOrSource;
  const setup = draftSetup(draft, activeModel, activeModelBackend, hasApiKey, freeTier); // t/3809, t/3839

  const modelGate = draftStartGate(draft.drafting, access, activeModel); // t/3868
  const noKey = draftNoKey(draft.drafting, access, activeModelBackend, activeModel, hasApiKey); // t/4019

  const seatTagIssue = seatKeys.map(id => seatTagRefusal(campFile(useTaxonomyStore.getState(), id)?.nodes ?? [], seatTags[id])).find(Boolean);
  const canStart = computeCanStart(sendableSource(hasSource, draft.drafting, access), selected.size, activeModelHasKey && !freeKeyBlocked, seatTagIssue, ollamaGate.missing);
  const startable = startAllowed(canStart, modelGate);

  const handlePresetSelect = (id: BuiltInPresetId) => {
    setBasePreset(id);
    const p = PRESET_DEFAULTS[id];
    setProtocolId(p.protocolId);
    setDialecticalStyle(p.dialecticalStyle);
    setConfrontationRounds(p.confrontationRounds);
    setArgumentationRounds(p.argumentationRounds);
    setConcludingRounds(p.concludingRounds);
    setStepMode(p.stepMode);
    if (id === 'socratic') { setSelected(new Set<SpeakerId>([seatKeys[0]])); setUserIsPover(false); }
  };

  // t/725: an anonymous visitor runs Quick take only (the server refuses the rest). A session that turns out to be
  // anonymous after the dialog opened (or a saved preset) puts the settings back to Quick take.
  useEffect(() => { if (quickOnly && (isCustom || basePreset !== 'quick')) handlePresetSelect('quick'); }, [quickOnly]);

  // Socratic leaves one voice, and a draft test hides the card that says why: every voice is back.
  useEffect(() => { if (draft.drafting && basePreset === 'socratic') { handlePresetSelect('quick'); setSelected(new Set<SpeakerId>(seatKeys)); } }, [draft.drafting]);

  const handleAudienceChange = (val: DebateAudience) => {
    setAudience(val);
    localStorage.setItem(topicKey(LS_LAST_AUDIENCE), val);
  };

  const handlePickFile = async () => {
    const result = await api.pickDocumentFile();
    if (result.cancelled || !result.filePath || !result.content) return;
    setSourceContent(result.content);
    const name = result.filePath.split(/[\\/]/).pop() || result.filePath; // a Windows path too: the whole path must not name the topic
    setSourceRef(name); // t/3816: the file name only; the path names the account and is saved and shared with the debate
    setFileName(name);
    if (!topic) setTopic(`Discuss: ${name.replace(/\.[^.]+$/, '')}`);
  };

  const handleRevertToTopic = () => {
    setSourceType('topic');
    setSourceRef('');
    setSourceContent('');
    setFileName('');
    setActiveAdder('none');
  };

  // t/1491: opened straight into the URL adder (Home), the dialog's own mount moves focus off the autofocused input once; that first blur must not
  // read as the reader clicking away and drop the adder. Every later blur on an empty field reverts as before.
  const ignoreFirstUrlBlur = useRef(initialSourceType === 'url');
  const handleUrlBlur = () => {
    if (ignoreFirstUrlBlur.current) { ignoreFirstUrlBlur.current = false; return; }
    if (!sourceRef.trim()) handleRevertToTopic();
  };

  const persistQueue = (next: typeof queuedTopics) => {
    setQueuedTopics(next);
    localStorage.setItem(topicKey(LS_TOPIC_QUEUE), JSON.stringify(next));
  };

  const handleQueueTopic = () => {
    const text = activeAdder === 'source' ? (sourceRef.trim() || sourceContent.slice(0, 200)) : topic.trim();
    if (!text) return;
    persistQueue([...queuedTopics, { text, sourceType: activeAdder === 'source' ? sourceType : 'topic', sourceRef: activeAdder === 'source' ? sourceRef.trim() : '', timestamp: new Date().toISOString() }]);
    setShowOverflow(false);
    onClose();
  };

  const openSettings = (section: SettingsSection = 'format') => {
    setSettingsSection(section);
    setShowSettings(true);
  };

  const handleSettingsApply = (changes: SettingsApply) => {
    setSelected(changes.selected);
    setUserIsPover(changes.userIsPover);
    handleAudienceChange(changes.audience);
    setProtocolId(changes.protocolId);
    setDialecticalStyle(changes.dialecticalStyle);
    setConfrontationRounds(changes.confrontationRounds);
    setArgumentationRounds(changes.argumentationRounds);
    setConcludingRounds(changes.concludingRounds);
    setStepMode(changes.stepMode);
    setNarrativeVoicing(changes.narrativeVoicing);
    setExcludeGreatestHits(changes.excludeGreatestHits);
    setUseCustomModel(changes.useCustomModel);
    setCustomModel(changes.customModel);
    setTemperature(changes.temperature);
    setTitleOverride(changes.titleOverride);
    setBackground(changes.background); setSeatTags(changes.seatTags);
    setShowSettings(false);
  };

  const handleSaveAsPreset = (name: string, settings: SettingsApply) => {
    try {
      const raw = localStorage.getItem(topicKey(LS_CUSTOM_PRESETS));
      const existing: { name: string; settings: Record<string, unknown>; basePreset: string }[] = raw ? JSON.parse(raw) : [];
      const entry = {
        name,
        basePreset,
        settings: {
          ...settings,
          selected: [...settings.selected],
        },
      };
      const idx = existing.findIndex(p => p.name === name);
      if (idx >= 0) existing[idx] = entry; else existing.push(entry);
      localStorage.setItem(topicKey(LS_CUSTOM_PRESETS), JSON.stringify(existing));
    } catch { /* telemetry — silent by design */ }
    setShowSettings(false);
  };

  const handleStart = useOneAtATime(async () => {
    // t/961: anonymous debates are OFF: say so and make no PUT (no empty shell), instead of a silent 'ready to begin'.
    if (anonDebatesOff) { setStartRefusal({ kind: 'debates_disabled' }); return; }
    const input = draft.input ?? { activeAdder, sourceType, sourceRef, fileName, sourceContent, topic }; // t/3772: a draft is a source
    const guard = validateDebateStart(startable, creating, isAnonymous, input.activeAdder, input.sourceType);
    const refused = await startRefusedLine(guard, draft.drafting, activeModelBackend);
    if (refused !== null) { if (refused) { setStartError(refused); refreshTier(); } return; }
    await checkGeminiOnboarding({ freeTier, geminiAllowlisted: userProfile?.geminiAllowlisted });
    setCreating(true);
    setStartError(null);
    setStartRefusal(null);

    try {
      const { finalTopic, finalContent } = await resolveFinalTopic(input.activeAdder, input.sourceType, input.sourceRef, input.fileName, input.sourceContent, input.topic);
      const povers = resolvePovers(selected, userIsPover);
      const effectiveModel = useCustomModel ? customModel : globalModel;
      const forDraft = setup.atStart(input.sourceContent, useCustomModel ? customModel : undefined);
      const { sourceTypeArg, sourceRefArg, contentArg } = buildDebateSourceArgs(input.activeAdder === 'source' ? input.sourceType : 'topic', input.sourceRef, finalContent, policyId);

      const chosen = savedChoices(draft.drafting, protocolId, audience, { debateTitle: titleOverride, background, evaluatorModel, confrontationRounds, argumentationRounds, concludingRounds, stepMode, excludeGreatestHits, narrativeVoicing, stageModels, seatTags });

      const id = await createDebate(
        finalTopic, povers, userIsPover, sourceTypeArg, sourceRefArg, contentArg,
        forDraft.debateModel, chosen.protocolId, savedTemperature(draft.drafting, temperature), chosen.audience,
        { ...chosen.options, ...draft.createOptions, ...forDraft.options },
      );
      await loadDebate(id);
      const creationWeights = buildCreationWeights(confrontationRounds, argumentationRounds, concludingRounds);
      getGlobalRecorder()?.record({ type: 'user.action', component: 'new-debate', level: 'info', message: 'debate.created', data: buildDebateCreatedData({ id, sourceType: sourceTypeArg, povers, userIsPover, effectiveModel, protocolId, temperature, audience, stepMode, stageModels, creationWeights }) });
      const store = useDebateStore.getState();
      store.updatePhase('clarification');
      await store.saveDebate('NewDebateDialog:create');
      // t/1188: the new debate opens in this page (loadDebate above made it the active debate). No second window:
      // the pop-out stays a choice, from the library row's pop-out button.

      // t/2149: the title of a URL or document debate is drafted from the source and saved by createDebate (runInteractiveTitleDraft); the dialog makes no title call of its own.

      closeAfterCreate(onClose, onCreated);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'new-debate-dialog', level: 'error', message: 'Failed to create debate', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      // t/725: an anonymous-limit refusal shows Design's line (with the sign-in links), never the server's text.
      const refusal = anonRefusalOf(err);
      if (refusal) setStartRefusal(refusal);
      else setStartError(err instanceof Error ? err.message : 'Failed to start debate. Please try again.');
      setCreating(false);
    }
  });

  return (
    <OnFreeKeyContext.Provider value={!!freeKey}>
    <div className="dialog-overlay" onClick={onClose}>
      {/* Screen A — 560 px single-column dialog (t/2199) */}
      <div
        ref={dialogRef}
        className="ndd-dialog"
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="ndd-dialog-header">
          <h2 className="ndd-dialog-title" id={titleId}>New debate</h2>
          <button type="button" className="ndd-close-btn" onClick={onClose} aria-label="Close">&times;</button>
        </div>

        <DebateUseSwitch use={draft.use} onChange={draft.setUse} draftAccess={access} />

        {/* Body — t/2199, t/2200 */}
        <DebateBodyContent
          draft={draft}
          companies={setup.companies}
          noKey={!!noKey}
          anonDebatesOff={anonDebatesOff}
          topic={topic} setTopic={setTopic}
          activeAdder={activeAdder} setActiveAdder={setActiveAdder}
          sourceType={sourceType} setSourceType={setSourceType}
          sourceRef={sourceRef} setSourceRef={setSourceRef}
          fileName={fileName} isAnonymous={isAnonymous} quickOnly={quickOnly}
          background={background} setBackground={setBackground}
          selected={selected} userIsPover={userIsPover}
          seatTags={seatTags} povTagRegistry={povTagRegistry}
          audience={audience} handleAudienceChange={handleAudienceChange}
          basePreset={basePreset} isCustom={isCustom} handlePresetSelect={handlePresetSelect}
          openSettings={openSettings}
          handlePickFile={handlePickFile} handleRevertToTopic={handleRevertToTopic} onUrlBlur={handleUrlBlur}
        />

        {/* Footer */}
        <div className="ndd-dialog-footer">
          {startError && (
            <div className="ndd-start-error" role="alert">
              {startError}
              <button type="button" className="ndd-retry-link" onClick={handleStart}>Retry</button>
            </div>
          )}{(startRefusal ?? (anonDebatesOff ? { kind: 'debates_disabled' as const } : null)) && <AnonStartRefusal refusal={startRefusal ?? { kind: 'debates_disabled' }} />}{renderSeatTagIssueBanner(startError, seatTagIssue, 'ndd-start-error')}
          <div className="ndd-footer-actions">
            <button
              type="button"
              className="ndd-advanced-link"
              onClick={() => openSettings('format')}
            >
              Advanced settings
              {diffCount > 0 && (
                <span className="ndd-change-badge" aria-label={`${diffCount} setting${diffCount > 1 ? 's' : ''} changed`}>
                  {diffCount}
                </span>
              )}
            </button>

            <div className="ndd-footer-right">
              <button type="button" className="btn ndd-cancel-btn" onClick={onClose}>Cancel</button>

              <div className="ndd-start-group">
                <button
                  type="button"
                  className="btn btn-primary ndd-start-btn"
                  onClick={handleStart}
                  disabled={!canStart || creating || anonDebatesOff}
                  {...modelGate.aria}
                  title={startTitle(hasSource, ollamaGate.missing ? ollamaGate.line : freeKeyBlocked, activeModelHasKey, draft.drafting)}
                >
                  {startLabel(draft.drafting, creating)}
                </button>
                <button
                  type="button"
                  className="btn btn-primary ndd-start-overflow-btn"
                  aria-label="More options"
                  aria-expanded={showOverflow}
                  onClick={() => setShowOverflow(v => !v)}
                  disabled={creating || anonDebatesOff}
                >
                  ▾
                </button>
                {showOverflow && (
                  <div className="ndd-overflow-menu" role="menu">
                    <button
                      type="button"
                      className="ndd-overflow-item"
                      role="menuitem"
                      onClick={handleQueueTopic}
                      disabled={!hasSource || draft.drafting}
                    >
                      Queue topic
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          <FreeKeyStartLine free={freeKey} />
          <DraftStartModelNotes gate={modelGate} hasKey={hasApiKey} noKey={noKey} onSwitch={model => { setUseCustomModel(true); setCustomModel(model); }} />
          <DebateStartHint show={!noKey && !freeKeyBlocked && !canStart && !creating && hasSource && selected.size >= 1}
            modelMissingLine={ollamaGate.missing ? ollamaGate.line : undefined} hasKey={activeModelHasKey} tier={tierInfo} />
        </div>
      </div>

      {/* Screen B — full settings dialog */}
      {showSettings && (
        <DebateSettingsDialog
          initialSection={settingsSection}
          isAnonymous={quickOnly}
          basePreset={basePreset}
          selected={selected} seatTags={seatTags}
          userIsPover={userIsPover}
          audience={audience}
          protocolId={protocolId}
          dialecticalStyle={dialecticalStyle}
          confrontationRounds={confrontationRounds}
          argumentationRounds={argumentationRounds}
          concludingRounds={concludingRounds}
          stepMode={stepMode}
          customModel={customModel}
          temperature={temperature}
          fixedTemperature={draft.drafting}
          globalModel={globalModel}
          excludeGreatestHits={excludeGreatestHits}
          narrativeVoicing={narrativeVoicing}
          titleOverride={titleOverride}
          background={background}
          onApply={handleSettingsApply}
          onClose={() => setShowSettings(false)}
          onSaveAsPreset={handleSaveAsPreset}
        />
      )}

      <GeminiOnboardingModal {...geminiModalProps} />

    </div>
    </OnFreeKeyContext.Provider>
  );
}
