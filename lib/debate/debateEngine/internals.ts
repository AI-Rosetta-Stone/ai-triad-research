// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { type DebateSession, type DebateSourceType, type SpeakerId, type DebatePacing } from '../types.js';
import type { SeatTag } from '../types/session.js';
import type { DialecticalStyle } from '../types/phase.js';

// ── Lifecycle stages (for stopAfterStage on resume) ─────

export type LifecycleStage =
  | 'synthesis-p1' | 'synthesis-p2' | 'synthesis-p3'
  | 'missing-arguments' | 'taxonomy-refinement'
  | 'extraction-coverage' | 'finalization';

// ── Config ───────────────────────────────────────────────

export interface DebateConfig {
  topic: string;
  /** Active topic's framing.domainPhrase, passed to prompt identity lines (t/2796). */
  domainPhrase?: string;
  /** Optional supporting context provided by the user — separate from the debate question. */
  background?: string;
  name?: string;
  sourceType: DebateSourceType;
  sourceRef?: string;
  sourceContent?: string;
  activePovers: Exclude<SpeakerId, 'user'>[];
  protocolId?: string;
  model: string;
  /** @deprecated Use `stageModels.evaluator` instead. Mapped automatically with deprecation warning. */
  evaluatorModel?: string;
  modelTier?: import('../types.js').ModelTier;
  speakerModels?: Record<string, string>;
  /** Backend IDs eligible for this multi-provider run — the `availableBackends ∩ tierMap` set from
   *  `resolveMultiProviderModels`. Must be provided alongside `speakerModels`; if absent on a
   *  multi-provider run the fingerprint degrades to model-mixed with a WARN (t/4040). */
  eligibleBackends?: string[];
  /** Fallback model chain for per-speaker failover. On hard failure (403, 500, empty), the engine tries each model in order, then falls back to the base `model`. Provided by the caller (server or Electron main). */
  fallbackChain?: string[];
  rounds: number;
  responseLength: 'brief' | 'medium' | 'detailed';
  enableClarification?: boolean;
  /** t/284 item 2 (ArCo): run resolution clause decomposition and anchor embedding after scope
   *  extraction even when clarification is off. Inquiry sets it true. Off by default. */
  anchorToResolution?: boolean;
  enableProbing?: boolean;
  probingInterval?: number;
  temperature?: number;
  /** Per-turn validation settings. Default: enabled, maxRetries=2. */
  turnValidation?: import('../types.js').TurnValidationConfig;
  /** App version string to stamp on the session. */
  appVersion?: string;
  /** Target audience for tone, language, and concern prioritization. */
  audience?: import('../types.js').DebateAudience;
  /** Round at which to inject gap arguments (0 = disabled, default = ceil(totalRounds/2)+1). */
  gapInjectionRound?: number;
  /** How often (in rounds) to run the responsive gap check after the initial injection. Default: 3. */
  gapCheckInterval?: number;
  /** Maximum total gap injections per debate (initial + responsive). Default: 3. */
  maxGapInjections?: number;
  /** Vocabulary terms for standardized term enforcement in persona prompts. */
  vocabulary?: {
    standardizedTerms: import('../../dictionary/types.js').StandardizedTerm[];
    colloquialTerms: import('../../dictionary/types.js').ColloquialTerm[];
  };
  /** Enable adaptive phase transitions instead of fixed round counts. */
  useAdaptiveStaging?: boolean;
  /** Pacing preset — controls max rounds and exit thresholds. Default: 'moderate'. */
  pacing?: DebatePacing;
  /** Dialectical style — derived from protocolId when not set explicitly. */
  dialecticalStyle?: DialecticalStyle;
  /** Override max total rounds (otherwise derived from pacing preset). */
  maxTotalRounds?: number;
  /** Override exploration exit threshold (otherwise derived from pacing preset). */
  argumentationExitThreshold?: number;
  /** Override synthesis exit threshold (otherwise derived from pacing preset). */
  concludingExitThreshold?: number;
  /** Allow early termination on health collapse. Default: true when adaptive staging is on. */
  allowEarlyTermination?: boolean;
  /** Per-phase max-round overrides — passed into PhaseTransitionConfig so phaseTransitions.ts applies them. */
  phaseBoundsOverride?: import('../types/phase.js').PhaseBoundsOverride;
  /** AbortSignal for external cancellation. When aborted, the engine stops at the next checkpoint. */
  signal?: AbortSignal;
  /** Model cost-tier ceiling for the failover chain. When set, `buildFailoverChain` filters out models with a higher tier rank than this model. Prevents cheap-run cost escalation via fallback. */
  maxModelId?: string;
  /** When set, `resume()` exits cleanly after the named lifecycle stage completes, returning the partial session. Used by the fault-injection harness to test individual pipeline stages. */
  stopAfterStage?: LifecycleStage;
  /** Minimum delay (ms) between consecutive API calls. 0 = no throttle (default). Recommended: 500-1000 for free-tier APIs. */
  throttleMs?: number;
  /** Timeout per brief-stage AI call (ms). Default: 60,000. Overrides the backend default for the brief stage only, enabling faster retries on slow models. */
  briefTimeoutMs?: number;
  /** Max brief-stage timeout retries before aborting the opening. Default: 3. */
  briefMaxRetries?: number;
  /** When set, calibration log writes go here instead of the resolved system data root.
   *  Prevents isolated experiment runs from contaminating the main calibration log (t/2219). */
  calibrationDataRoot?: string;
  /** Set by a host that reads another topic's pack through a storage backend: the run then writes no topic data (t/3136). */
  packOnStorage?: boolean;
  /** Perturbation testing config — inject adversarial prompt at a specific turn for resilience evaluation. Evaluation/benchmark only. */
  perturbation?: import('../types.js').PerturbationConfig;
  /** Run topic wisdom scoring at setup. Default: true. */
  enableWisdomEvaluation?: boolean;
  /** Composite score (0-20) below which topic reframing triggers. Default: 10. */
  wisdomReframeThreshold?: number;
  /** Auto-apply rewritten topic when below threshold. Default: true. When false, score is computed but topic is not reframed. */
  wisdomAutoReframe?: boolean;
  /** Embedding callback for crux registry dedup and seeding. When provided, enables cross-debate crux persistence. */
  embedFn?: (text: string) => Promise<number[]>;
  /** Enable salience beacon in draft prompts to reduce scope drift (experiment). */
  salienceBeacon?: boolean;
  /** Enable cross-camp node injection when camp insularity is critical (BEA RUE). Default: false. */
  enableInsularityIntervention?: boolean;
  /** t/2346: consensus protocols only. One question to every camp (what would you still keep that the others reject): 'midpoint' = once after the middle round, N = after every Nth round. Answers are tagged `difference_check` and enter no argument-network edges. Off when unset. */
  differenceCheck?: 'midpoint' | number;
  /** t/2331: the evidence stage's budget per turn (CLI `evidenceBudget`); absent = the stage defaults (3 facts, 2 key points). */
  evidenceBudget?: { facts: number; keyPoints: number };
  /** t/2331: facts that may be filed against the opponent's node (CLI `contradictFacts`); absent = the default (1), 0 = off. */
  contradictFacts?: number;
  /** t/2331: the plan stage is asked for `target_nodes` on the envelope path, which switches the evidence stage on (it needs them). Off by default; recorded in the saved debate's origin.config_summary. */
  planTargetNodes?: boolean;
  /** t/2342: the draft opens with a short sentence saying how it uses each earlier point its plan targets (adopt, refine, dispute), naming the point in words. Off by default. */
  statementLeadIn?: boolean;
  /** t/2344: list the terms earlier statements already defined (with who defined them and the first 12 words) in each draft prompt, so a term is defined once per debate. Off by default. */
  defineOnce?: boolean;
  /** Enable stagnation-gated diversity-injection round (t/1280). Off by default — experiment flag. */
  enableDiversityRound?: boolean;
  /** Exclude greatest-hits (retread) nodes from debate node selection (t/1438). Requires calibration/greatest-hits.json. */
  excludeGreatestHits?: boolean;
  /** Moderator voices each camp's story before the openings; debaters affirm or amend their own (h3). Off by default — experiment flag. */
  narrativeVoicing?: boolean;
  /** Inject comp-linguist per-POV, per-BDI situation register-statements at setup (t/1450 experiment). Off by default. */
  enableSituationStatements?: boolean;
  /** Use debate_grounding register text instead of description when present on a node (t/3366). Off by default. Falls back to description per node when field absent. */
  useDebateGrounding?: boolean;
  /** t/412 experiment arm B: each node's prompt text is its best-matching synthetic statement against the debate query, with skip-and-backfill for nodes without one. Never description or plain_description (TL p/140#24). Takes precedence over useDebateGrounding. Off by default. */
  useSyntheticStatementGrounding?: boolean;
  /** t/388: the opening plan prompt asks each ATTACK to end with "targeting node <taxonomy_anchor>", naming the speaker's own claim it hits, so the claim-map card can place the attack. Changes every opening plan prompt, so it is off by default; default-on needs the PI's go (Comp-Linguist ruling t/388#47). When on, the engine also checks each anchor against the plan's own claims. When off, anchors are not looked at and no plan is changed (TL condition p/32#134). */
  planAttackAnchors?: boolean;
  /** Rank situation selection by weighted breadth score (relevance + freshness + bdi_entropy via PRE_DEBATE_WEIGHTS) instead of pure relevance (t/3411 experiment). Off by default. */
  breadthAwareSituationSelection?: boolean;
  /** Enable over-generate/select/rewrite pipeline: N=3 drafts, dedup, greedy top-K, rewrite, coherence gate (t/1581). */
  experiment_overgen_select_rewrite?: boolean;
  /** Exploration summary from a prior cheap-engine run — seeds cruxes, situations, AN priming, and config overrides. */
  explorationSummary?: import('../explorationSummary.js').ExplorationSummary;
  /** Use restructured BRIEF prompt (YOUR TASK → REFERENCE → CURRENT STATE) instead of inline context. Experiment flag (t/1029). */
  useBackgroundPrompt?: boolean;
  /** Per-stage model overrides. Omitting a key falls back to `model`. */
  stageModels?: {
    brief?: string;
    plan?: string;
    draft?: string;
    cite?: string;
    evaluator?: string;
    scope?: string;
    summary?: string;
    moderator?: string;
    crux?: string;
  };
  /** @deprecated Use `stageModels` instead. Mapped automatically with deprecation warning. */
  utilityModels?: {
    summary?: string;
    scope?: string;
    moderator?: string;
    crux?: string;
  };
  /** Snapshot callback for incremental persistence. Fired after each completed round and before rethrowing on fatal errors. Callers use this to write crash-recovery files. */
  onSnapshot?: (session: DebateSession, trigger: 'round_complete' | 'error') => void;
  /** UsageID call dependencies. When present, eligible call sites use `callByUsage()` from the usage registry instead of direct adapter calls. */
  usageDeps?: import('../../ai-client/usageRegistry.js').UsageCallDeps;
  /** Moderation mode. 'talmudic' enables dialectical examination with source cards. Default: 'standard'. */
  moderatorMode?: string;
  /** Talmudic reference corpus config — requires moderatorMode 'talmudic'. */
  talmudicReferences?: import('../types.js').TalmudicReferencesConfig;
  /** Per-seat tag assignment for one POV (t/3965). Set by deriveDebateConfig from request.tagSelection; copied verbatim to session.seat_tags by initSession. */
  seat_tags?: Partial<Record<SpeakerId, SeatTag>>;
  /**
   * Runtime-injected soul resolver (t/3975/t/4007).
   * - cli/server/Electron main: pass soulDocLoader.resolvePoverInfo
   * - Electron renderer / web: pass tagSoulRegistry.resolvePoverInfo
   * Shared lib/debate code must not import either loader directly.
   */
  soulResolver?: import('../soulDocSchema.js').SoulResolverFn;
  /** The resolved persona set of the debate's topic (t/2878): `resolvePackPersonas(topic)` for a topic that is not the built-in AI one, whose seats the code table cannot answer. Required there; ignored for the built-in topic. */
  personas?: import('../personaResolver.js').ResolvedPersonaSet;
  /** t/492: document titles for evidence citations (doc_id → title, link, provenance label), supplied by a host that has no sources directory on disk, such as the hosted server, which builds it from sources-index.json with `docMetaMapFromSourcesIndex`. When present the engine uses it and does not read the filesystem. When absent the engine reads the sources directory, as before. */
  docTitles?: import('../evidenceFromSummaries.js').DocMetaMap;
}

export interface DebateProgress {
  phase: string;
  speaker?: string;
  round?: number;
  totalRounds?: number;
  message: string;
  /** Present when phase is 'retry' — retry attempt details. */
  retry?: { attempt: number; maxRetries: number; backoffSeconds: number };
  /** Present when phase is 'brief.timeout', 'brief.retrying', or 'brief.retries_exhausted'. */
  brief?: { agent: string; attempt: number; maxRetries: number; elapsedMs: number };
}

/**
 * Narrow internal contract exposed by `DebateEngine._internal` (ADR-007 split, t/1778).
 *
 * The extracted phase/helper modules under `debateEngine/` receive the engine instance
 * typed as this interface. It enumerates exactly the private state fields and helper
 * methods those modules read/write — the deliberate, minimal "widening" of the class's
 * internals. It is NOT re-exported from `debateEngine.ts` and is NOT part of the public API.
 */
export interface DebateEngineInternals {
  // ── core state ──
  config: DebateConfig;
  session: DebateSession;
  taxonomy: import('../taxonomyLoader.js').DebateTaxonomy;
  /** The debate's topic (t/2778, PA ruling t/2778#9): the camps' keys and prefixes. Logic reads only members a page context also has. */
  topic: import('../../topic/browser.js').TopicContext;
  adapter: import('../aiAdapter.js').AIAdapter;
  apiCallCount: number;
  totalResponseTimeMs: number;
  lastApiCallTime: number;

  // ── context / injection state ──
  _lastInjectionManifest: import('../taxonomyContext.js').ContextInjectionManifest | null;
  _lastRelevanceScores: Map<string, number> | null;
  _activatedSituations: { id: string; text: string }[];
  _contextManifests: import('../taxonomyGapAnalysis.js').ContextManifestEntry[];
  _situationScoreAdjustments: Map<string, number> | null;
  _nodeLabelMap?: Map<string, string>;

  // ── Talmudic corpus ──
  _talmudicCorpus: import('../types.js').TalmudicCorpus | null;

  // ── moderator / adaptive-staging state ──
  _midpointEvalDone: boolean;
  _perturbationEntryId: string | null;
  _moderatorState: import('../types.js').ModeratorState | null;
  _adaptiveConfig: import('../types.js').PhaseTransitionConfig | null;
  _phaseState: import('../types.js').PhaseState | null;
  _signalRegistry: import('../types.js').Signal[] | null;
  _adaptiveDiagnostics: import('../types.js').AdaptiveStagingDiagnostics | null;
  _boundaryEmbeddings: import('../doctrinalAnchoring.js').BoundaryEmbeddings | null;
  _signalHistory: Map<string, { round: number; value: number }[]>;
  _peakTrackers: Map<string, number>;

  // ── exploration / crux / insularity state ──
  _priorCruxContext: string;
  _explorationBoosts: Map<string, number>;
  _explorationPriming: string;
  _insularityInterventions: { speaker: string; round: number; injected_node_id: string; target_camp: string }[];
  _overgenCoherenceGateMiss: boolean;

  // ── rate-limit state ──
  /** First billing failure seen (t/1551). While set, checkAborted stops the debate with it. */
  _billingFailure?: import('../billingFailure.js').BillingFailureError;
  _rateLimitBackoffMs: number;
  _lastRateLimitTime: number;

  // ── collaborator pipelines ──
  _topicPipeline: import('../topicPipeline.js').TopicPipeline;
  _claimPipeline: import('../claimExtractionPipeline.js').ClaimExtractionPipeline;
  _synthesisPipeline: import('../synthesisPipeline.js').SynthesisPipeline;

  // ── t/1781 settle-gate: pending non-blocking claim verifications ──
  _pendingClaimVerifications: Promise<void>[];

  // ── lazy evidence indices (getters) ──
  readonly sourceEvidenceIndex: import('../evidenceFromSummaries.js').SourceEvidenceIndex | undefined;
  readonly docTitles: import('../evidenceFromSummaries.js').DocMetaMap | undefined;

  // ── helper methods that remain on the orchestrator ──
  progress(phase: string, speaker?: string, message?: string, round?: number): void;
  briefProgress(phase: string, speaker: string | undefined, message: string, brief: NonNullable<DebateProgress['brief']>): void;
  warn(operation: string, error: unknown, recovery: string): void;
  checkAborted(): void;
  emitSnapshot(trigger: 'round_complete' | 'error'): void;
  throttle(): Promise<void>;
  addEntry(entry: Omit<import('../types.js').TranscriptEntry, 'id' | 'timestamp'>): import('../types.js').TranscriptEntry;
  recordDiagnostic(entryId: string, data: Partial<import('../types.js').EntryDiagnostics>): void;
  summarizeEntry(entry: import('../types.js').TranscriptEntry): Promise<void>;
  generate(prompt: string, label: string, timeoutMs?: number): Promise<string>;
  generateWithModel(prompt: string, label: string, model: string, timeoutMs?: number, temperature?: number): Promise<string>;
  stageGenerate(prompt: string, model: string, options: { temperature?: number; timeoutMs?: number }, label: string): Promise<string>;
  executeWithModelFailover<T>(speaker: string, execute: (model: string) => Promise<T>): Promise<T>;
  getKnownNodeIds(): Set<string>;
  getPolicyIds(): Set<string>;
  getSuppressedHints(): Set<string>;
  /** Returns the resolved soul for a speaker. For tagged seats, returns the wing soul; for untagged, returns POVER_INFO[poverId]. */
  getSoulForSpeaker(poverId: string): import('../types.js').PovInfo;
  updateHintStreaks(speaker: string, firedHints: string[]): void;
  updateSituationCitations(currentRefs: import('../types.js').TaxonomyRef[]): void;
}
