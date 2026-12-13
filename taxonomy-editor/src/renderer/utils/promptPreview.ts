// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Generates a fully assembled prompt preview with real data from active sessions.
 * Used by the Prompt Inspector (Phase A). Mirrors the debate engine's prompt
 * assembly logic outside its normal execution flow.
 */

import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { seatSouls, type SeatSouls } from '../hooks/useDebateStore/shared/seatSouls';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../hooks/useDebateStore';
import { formatTaxonomyContext } from './taxonomyContext';
import type { TaxonomyContext } from './taxonomyContext';
import type { PovNode, SituationNode } from '../types/taxonomy';
import { interpretationText } from '../types/taxonomy';
import type { PromptPreviewResult } from '@lib/debate/types';
import type { DebateSession } from '@lib/debate/types/session';
import {
  clarificationPrompt,
  concludingPrompt,
  openingStatementPrompt,
  debateResponsePrompt,
  crossRespondSelectionPrompt,
  crossRespondPrompt,
  debateSynthesisPrompt,
  probingQuestionsPrompt,
  factCheckPrompt,
  contextCompressionPrompt,
  situationClarificationPrompt,
} from '../prompts/debate';
import { formatLineageContext } from '@lib/debate/topicCritique';
import { POVER_INFO } from '../types/debate';

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function section(name: string, text: string): { name: string; charCount: number; tokenEstimate: number } {
  return { name, charCount: text.length, tokenEstimate: estimateTokens(text) };
}

function getTaxCtx(pov: string): TaxonomyContext {
  const state = useTaxonomyStore.getState();
  const povFile = state[pov as 'accelerationist' | 'safetyist' | 'skeptic'];
  const povNodes: PovNode[] = povFile?.nodes ?? [];
  const situationNodes: SituationNode[] = state.situations?.nodes ?? [];
  const policyRegistry = (state.policyRegistry ?? []).map(p => ({ id: p.id, action: p.action, source_povs: p.source_povs }));
  return { povNodes, situationNodes, policyRegistry };
}

function getDebateState() {
  return useDebateStore.getState();
}

function formatTranscript(maxEntries = 10): string {
  const { activeDebate } = getDebateState();
  if (!activeDebate?.transcript?.length) return '(no transcript yet)';
  const entries = activeDebate.transcript.slice(-maxEntries);
  return entries.map(e => {
    const label = e.speaker === 'system' ? 'System' :
      (POVER_INFO[e.speaker as keyof typeof POVER_INFO]?.label ?? e.speaker);
    return `[${label}]: ${e.content.slice(0, 500)}${e.content.length > 500 ? '...' : ''}`;
  }).join('\n\n');
}

/** The souls of the first non-user seat, which the preview shows (t/3975: its tag soul when the seat is
 *  tagged, so the inspector shows what that seat is really sent). Falls back to the accelerationist seat. */
function previewSeatSouls(session: Pick<DebateSession, 'seat_tags' | 'active_povers'>): SeatSouls {
  const first = session.active_povers?.find(p => p !== 'user');
  const seat = first && first in POVER_INFO ? first as keyof typeof POVER_INFO : 'accelerationist';
  return seatSouls(session, seat);
}

/** Generate a fully assembled prompt preview for the given prompt ID. */
export function generatePromptPreview(promptId: string): PromptPreviewResult | null {
  const debate = getDebateState();
  const session = debate.activeDebate;

  if (!session) return null;

  const topic = session.topic?.refined || session.topic?.original || '(no topic)';
  const previewSouls = previewSeatSouls(session);
  const poverInfo = previewSouls.soul;
  const pov = poverInfo.pov;
  const ctx = getTaxCtx(pov);
  const taxonomyBlock = formatTaxonomyContext(ctx, pov);
  const transcript = formatTranscript();
  const sections: { name: string; charCount: number; tokenEstimate: number }[] = [];

  const lineageFrame = session.topic?.critique?.lineage_frame;
  const lineageCtx = lineageFrame && lineageFrame.length > 0 ? formatLineageContext(lineageFrame) : undefined;

  try {
    const text = assemblePromptText(promptId, topic, poverInfo, pov, ctx, taxonomyBlock, transcript, lineageCtx, previewSouls);
    if (!text) return null;

    sections.push(section('Prompt', text));
    return {
      text,
      tokenEstimate: estimateTokens(text),
      sections,
    };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'prompt-preview',
      level: 'warn',
      message: 'Failed to assemble prompt preview',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}

function assemblePromptText(
  promptId: string,
  topic: string,
  poverInfo: { label: string; pov: string; personality: string },
  pov: string,
  ctx: { povNodes: any[]; situationNodes: any[]; policyRegistry: any[] },
  taxonomyBlock: string,
  transcript: string,
  lineageCtx: string | undefined,
  previewSouls: { soul: any; opponentSouls: any[] },
): string | null {
  switch (promptId) {
    case 'debate-clarification':
      return clarificationPrompt(topic);
    case 'debate-situation-clarification':
      return buildSituationClarification(ctx.situationNodes[0]);
    case 'debate-synthesis-topic':
      return concludingPrompt(topic, '(clarification Q&A would appear here)');
    case 'debate-opening':
      return openingStatementPrompt(
        poverInfo.label,
        pov,
        poverInfo.personality,
        topic,
        taxonomyBlock,
        previewSouls.soul.opponentSouls,
      );
    case 'debate-response':
      return debateResponsePrompt(
        poverInfo.label,
        pov,
        poverInfo.personality,
        topic,
        taxonomyBlock,
        transcript,
        '(question would appear here)',
        'all',
        undefined, undefined, undefined, undefined,
        lineageCtx,
        previewSouls.soul, previewSouls.opponentSouls,
      );
    case 'debate-cross-selection':
      return crossRespondSelectionPrompt(transcript, session.active_povers?.filter(p => p !== 'user') ?? []);
    case 'debate-cross-respond':
      return crossRespondPrompt(
        poverInfo.label,
        pov,
        poverInfo.personality,
        topic,
        taxonomyBlock,
        transcript,
        '(focus point)',
        'all',
        undefined, undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, undefined,
        previewSouls.soul, previewSouls.opponentSouls,
      );
    case 'debate-full-synthesis':
      return debateSynthesisPrompt(topic, transcript);
    case 'debate-probing':
      return probingQuestionsPrompt(topic, transcript, []);
    case 'debate-fact-check':
      return factCheckPrompt('(selected text)', '(context)', taxonomyBlock, '');
    case 'debate-compression':
      return contextCompressionPrompt(transcript);
    default:
      return null;
  }
}

function buildSituationClarification(sitNode: any): string {
  if (!sitNode) return '(no situation node available)';
  return `[${sitNode.id}] ${sitNode.label}: ${sitNode.description}\nInterpretations:\n  Acc: ${interpretationText(sitNode.interpretations.accelerationist)}\n  Saf: ${interpretationText(sitNode.interpretations.safetyist)}\n  Skp: ${interpretationText(sitNode.interpretations.skeptic)}`;
}

function getDebateSession(): Pick<DebateSession, 'seat_tags' | 'active_povers'> | undefined {
  const { activeDebate } = getDebateState();
  return activeDebate;
}
