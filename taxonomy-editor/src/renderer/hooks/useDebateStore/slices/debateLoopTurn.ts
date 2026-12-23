// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1874: askQuestion and generateNewsReport (debateLoopSlice) split into small steps so every function is
// cyclomatic complexity <= 10. Behaviour-preserving extraction; the slice keeps the public actions.

import { buildDebateResponsePrompt } from '../shared/prompts';
import { seatSouls } from '../shared/seatSouls';
import type { DebateStore } from '../types';
import type { DebateSession, PovInfo, SpeakerId, TaxonomyRef } from '../../../types/debate';
import { POVER_INFO, AI_POVERS } from '../../../types/debate';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { parsePoverResponse, formatRecentTranscript } from '@lib/debate/helpers';
import { formatTaxonomyContext } from '../../../utils/taxonomyContext';
import { debatePolicyQuery } from '../../../utils/debatePolicyQuery'; // t/2892: the topic the policy list is ranked against
import { formatCommitments, formatEstablishedPoints } from '../../../prompts/argumentNetwork';
import { storeTopic } from '../shared/storeTopic';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import { getSpeakerModel } from '../shared/modelConfig';
import { generateTextWithProgress, summarizeTranscriptEntry } from '../shared/generation';
import { isCancellationError } from '../shared/guards';
import { recordDiagnostic } from '../shared/diagnostics';
import { buildLineageContext, serializeNodeSourceMap, formatDebaterEdgeContext, getRelevantTaxonomyContext } from '../shared/taxonomyContext';
import { extractClaimsAndUpdateAN } from '../shared/argumentNetwork';

type AiPover = (typeof AI_POVERS)[number];
export type Get = () => DebateStore;
export type Set = (partial: Partial<DebateStore>) => void;
type RelevanceContext = Awaited<ReturnType<typeof getRelevantTaxonomyContext>>;

/** The first @-target that is not an active pover, as the user-facing error; null when all are active. */
export function inactiveTargetError(activeDebate: DebateSession, targets: SpeakerId[]): string | null {
  for (const t of targets) {
    if (!activeDebate.active_povers.includes(t)) {
      const label = t === 'user' ? 'You' : POVER_INFO[t as Exclude<SpeakerId, 'user'>]?.label || t;
      return `${label} is not in this debate`;
    }
  }
  return null;
}

/** Targeted: only the mentioned POVers. Untargeted: every active AI POVer. */
export function selectRespondingPovers(activeDebate: DebateSession, targets: SpeakerId[]): AiPover[] {
  const aiPovers = AI_POVERS.filter((p) => activeDebate.active_povers.includes(p));
  return targets.length > 0 ? aiPovers.filter((p) => targets.includes(p)) : aiPovers;
}

/** Socratic step mode (t/2516): one AI response per user question. */
export function stopsAfterFirstResponder(activeDebate: DebateSession): boolean {
  return !!activeDebate.adaptive_staging?.step_mode && activeDebate.protocol_id === 'socratic';
}

/** Copies the context-injection relevance score onto each ref that has one. */
export function applyRelevanceScores(taxonomyRefs: TaxonomyRef[], nodeScores: Map<string, number> | undefined): void {
  if (!nodeScores) return;
  for (const ref of taxonomyRefs) {
    const score = nodeScores.get(ref.node_id);
    if (score != null) ref.relevance_score = score;
  }
}

function recentTranscript(get: Get, count: number): string {
  return formatRecentTranscript(get().activeDebate!.transcript, storeTopic(), count, get().activeDebate!.context_summaries);
}

interface QuestionPromptParts {
  prompt: string;
  taxonomyBlock: string;
  commitBlock: string;
  ctx: RelevanceContext;
  label: string;
}

export interface QuestionTurnInput {
  activeDebate: DebateSession;
  poverId: AiPover;
  targets: SpeakerId[];
  cleanedInput: string;
  topic: string;
  model: string;
  get: Get;
  set: Set;
  isStillValid: () => boolean;
}

/** The taxonomy context plus this speaker's commitments, established points and edge context. */
async function buildTaxonomyBlock(input: QuestionTurnInput, info: PovInfo): Promise<{ ctx: RelevanceContext; commitBlock: string; taxonomyBlock: string }> {
  const { poverId, topic, get } = input;
  const ctx = await getRelevantTaxonomyContext(info.pov, topic, recentTranscript(get, 4));
  const nodes = get().activeDebate?.argument_network?.nodes || [];
  const speakerClaims = nodes.filter(n => n.speaker === poverId);
  const commitBlock = formatCommitments(
    get().activeDebate?.commitments?.[poverId] || { asserted: [], conceded: [], challenged: [] },
    speakerClaims,
  );
  const allANNodes = (get().activeDebate?.argument_network?.nodes || []).map(n => ({
    id: n.id, text: n.text, speaker: POVER_INFO[n.speaker as Exclude<SpeakerId, 'user'>]?.label || n.speaker,
  }));
  const establishedBlock = formatEstablishedPoints(allANNodes, info.label, storeTopic(), 10);
  const edgeBlock = formatDebaterEdgeContext(info.pov);
  const taxonomyBlock = formatTaxonomyContext(ctx, info.pov, undefined, { policyQuery: debatePolicyQuery(get().activeDebate) }) + commitBlock + establishedBlock + edgeBlock;
  return { ctx, commitBlock, taxonomyBlock };
}

async function buildQuestionPrompt(input: QuestionTurnInput): Promise<QuestionPromptParts> {
  const { activeDebate, poverId, targets, cleanedInput, topic, get } = input;
  const souls = seatSouls(activeDebate, poverId); // t/3975: tag-aware soul for this seat
  const info = souls.soul;
  const { ctx, commitBlock, taxonomyBlock } = await buildTaxonomyBlock(input, info);
  // Use the most current transcript (includes responses from prior POVers in this round)
  const drDocAnalysis = activeDebate.document_analysis;
  const prompt = buildDebateResponsePrompt(
    souls,
    topic,
    taxonomyBlock,
    recentTranscript(get, 8),
    cleanedInput,
    targets.length > 0 ? poverId : 'all',
    drDocAnalysis ? undefined : (activeDebate.source_content || undefined),
    get().responseLength,
    drDocAnalysis,
    activeDebate.audience,
    buildLineageContext(),
  );
  return { prompt, taxonomyBlock, commitBlock, ctx, label: info.label };
}

/** Generates one pover's answer and records it. False means the run was superseded or cancelled: stop the loop without saving. */
async function generateQuestionResponse(input: QuestionTurnInput, parts: QuestionPromptParts): Promise<boolean> {
  const { activeDebate, poverId, model, get, set, isStillValid } = input;
  const { prompt, taxonomyBlock, commitBlock, ctx, label } = parts;
  const speakerModel = getSpeakerModel(activeDebate, poverId, model);
  const t0 = Date.now();
  const { text } = await generateTextWithProgress(prompt, speakerModel, `${POVER_INFO[poverId].label} is responding (${speakerModel})`, set);
  const responseTime = Date.now() - t0;
  if (!isStillValid()) return false;
  const { statement, taxonomyRefs, meta } = parsePoverResponse(text);
  applyRelevanceScores(taxonomyRefs, ctx.nodeScores);
  // Serialize source tracking for diagnostics display
  const relevanceSources = serializeNodeSourceMap(ctx.nodeSourceMap, taxonomyRefs);
  get().addTranscriptEntry({
    type: 'statement',
    speaker: poverId,
    content: statement,
    taxonomy_refs: taxonomyRefs,
    policy_refs: meta.policy_refs,
    addressing: 'user',
    metadata: { ...meta, relevance_sources: relevanceSources, injection_manifest: ctx.injectionManifest },
  });
  const lastEntry = get().activeDebate?.transcript.slice(-1)[0];
  if (lastEntry) {
    recordDiagnostic(get, set, lastEntry.id, {
      prompt,
      raw_response: text,
      model,
      response_time_ms: responseTime,
      taxonomy_context: taxonomyBlock,
      commitment_context: commitBlock || undefined,
    });
    void extractClaimsAndUpdateAN(statement, poverId, lastEntry.id, taxonomyRefs.map(r => r.node_id), get, set, meta.my_claims);
    await summarizeTranscriptEntry(lastEntry.id, statement, label, model, get, set);
  }
  return true;
}

/** One pover answers the user's question. False when the loop must end without the closing save. */
export async function respondToQuestion(input: QuestionTurnInput): Promise<boolean> {
  const { activeDebate, get, set } = input;
  const parts = await buildQuestionPrompt(input);
  const label = parts.label;
  try {
    return await generateQuestionResponse(input, parts);
  } catch (err) {
    // User cancel / model switch (t/2508) — bail quietly, no error toast (helper logged info).
    if (isCancellationError(err)) { set({ debateGenerating: null }); return false; }
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: activeDebate?.id,
      component: 'debate-store',
      level: 'error',
      message: `${label} failed to respond (user prompt)`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    get().addTranscriptEntry({
      type: 'system',
      speaker: 'system',
      content: `${label} failed to respond: ${mapErrorToUserMessage(err, { kind: 'ai' })}`,
      taxonomy_refs: [],
    });
    return true;
  }
}

// ── generateNewsReport ──────────────────────────────────────────────

const RETRY_FAILED_MESSAGE = 'Your debate synthesis wasn\'t saved to the server. The auto-save attempt failed — please save the debate manually and try again.';

export function hasSynthesisEntry(activeDebate: DebateSession): boolean {
  return activeDebate.transcript.some(e => (e.type as string) === 'synthesis' || e.type === 'concluding');
}

/** The server refused because the synthesis is not persisted yet: save, then ask once more. */
async function retryNewsReportAfterSave(activeDebate: DebateSession, get: Get, set: Set): Promise<void> {
  try {
    await get().saveDebate('news-report-save-retry');
    const retryResult = await api.generateNewsReport(activeDebate.id);
    set({ newsReport: retryResult.article, newsReportLoading: false });
  } catch (retryErr) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      debate_id: activeDebate?.id,
      component: 'debate-store',
      level: 'error',
      message: 'News report save & retry failed',
      error: { name: (retryErr as Error).name ?? 'Error', message: String(retryErr), stack: (retryErr as Error).stack },
    });
    set({ newsReportError: RETRY_FAILED_MESSAGE, newsReportLoading: false });
  }
}

/** The server refused because the synthesis is not persisted yet (the catch in the slice records it, ADR-003). */
export function isMissingSynthesisError(errMsg: string): boolean {
  return /synthesis must exist/i.test(errMsg);
}

/** After the failure is recorded: save and retry once for a missing synthesis, otherwise show the failure. */
export async function finishNewsReportFailure(errMsg: string, activeDebate: DebateSession, get: Get, set: Set): Promise<void> {
  if (isMissingSynthesisError(errMsg)) {
    await retryNewsReportAfterSave(activeDebate, get, set);
    return;
  }
  set({ newsReportError: `News report generation failed: ${errMsg}`, newsReportLoading: false });
}
