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

type PromptSection = ReturnType<typeof section>;
interface PromptBuild { text: string; sections: PromptSection[] }

interface PromptBuilderContext {
  session: DebateSession;
  topic: string;
  previewSouls: SeatSouls;
  poverInfo: SeatSouls['soul'];
  pov: string;
  ctx: TaxonomyContext;
  taxonomyBlock: string;
  transcript: string;
  lineageCtx: string | undefined;
}

type PromptBuilder = (context: PromptBuilderContext) => PromptBuild;

function simplePrompt(text: string): PromptBuild {
  return { text, sections: [section('Prompt', text)] };
}

function buildSituationClarification({ topic, ctx }: PromptBuilderContext): PromptBuild {
  const sitNode = ctx.situationNodes[0];
  const sitContext = sitNode
    ? `[${sitNode.id}] ${sitNode.label}: ${sitNode.description}\nInterpretations:\n  Acc: ${interpretationText(sitNode.interpretations.accelerationist)}\n  Saf: ${interpretationText(sitNode.interpretations.safetyist)}\n  Skp: ${interpretationText(sitNode.interpretations.skeptic)}`
    : '(no situation node available)';
  return simplePrompt(situationClarificationPrompt(topic, sitContext));
}

function buildOpening(context: PromptBuilderContext): PromptBuild {
  const { session, topic, previewSouls, poverInfo, pov, taxonomyBlock, lineageCtx } = context;
  const text = openingStatementPrompt(
    poverInfo.label,
    pov,
    poverInfo.personality,
    topic,
    taxonomyBlock,
    session.source_content ?? '',
    true,
    undefined, undefined, undefined, undefined, undefined,
    lineageCtx,
    previewSouls.soul, previewSouls.opponentSouls,
  );
  return {
    text,
    sections: [
      section('Instructions', text.slice(0, text.indexOf(taxonomyBlock))),
      section('Taxonomy Context', taxonomyBlock),
    ],
  };
}

function buildResponse(context: PromptBuilderContext): PromptBuild {
  const { topic, previewSouls, poverInfo, pov, taxonomyBlock, transcript, lineageCtx } = context;
  const text = debateResponsePrompt(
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
  return {
    text,
    sections: [
      section('Instructions', text.length.toString()),
      section('Taxonomy Context', taxonomyBlock),
      section('Transcript', transcript),
    ],
  };
}

function buildCrossSelection({ session, transcript }: PromptBuilderContext): PromptBuild {
  const povers = session.active_povers?.filter(p => p !== 'user') ?? [];
  return simplePrompt(crossRespondSelectionPrompt(transcript, povers));
}

function buildCrossRespond(context: PromptBuilderContext): PromptBuild {
  const { topic, previewSouls, poverInfo, pov, taxonomyBlock, transcript } = context;
  const text = crossRespondPrompt(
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
    // t/4007: lib requires the resolved soul (no POVER_INFO fallback).
    previewSouls.soul, previewSouls.opponentSouls,
  );
  return {
    text,
    sections: [section('Taxonomy Context', taxonomyBlock), section('Transcript', transcript)],
  };
}

function buildFullSynthesis({ topic, transcript }: PromptBuilderContext): PromptBuild {
  const text = debateSynthesisPrompt(topic, transcript);
  return {
    text,
    sections: [section('Instructions', text.slice(0, 500)), section('Transcript', transcript)],
  };
}

function buildFactCheck({ taxonomyBlock }: PromptBuilderContext): PromptBuild {
  const text = factCheckPrompt('(selected text)', '(context)', taxonomyBlock, '');
  return { text, sections: [section('Taxonomy Context', taxonomyBlock)] };
}

function buildCompression({ transcript }: PromptBuilderContext): PromptBuild {
  const text = contextCompressionPrompt(transcript);
  return { text, sections: [section('Transcript', transcript)] };
}

const PROMPT_BUILDERS: Record<string, PromptBuilder> = {
  'debate-clarification': ({ topic }) => simplePrompt(clarificationPrompt(topic)),
  'debate-situation-clarification': buildSituationClarification,
  'debate-synthesis-topic': ({ topic }) => simplePrompt(concludingPrompt(topic, '(clarification Q&A would appear here)')),
  'debate-opening': buildOpening,
  'debate-response': buildResponse,
  'debate-cross-selection': buildCrossSelection,
  'debate-cross-respond': buildCrossRespond,
  'debate-full-synthesis': buildFullSynthesis,
  'debate-probing': ({ topic, transcript }) => simplePrompt(probingQuestionsPrompt(topic, transcript, [])),
  'debate-fact-check': buildFactCheck,
  'debate-compression': buildCompression,
};

function makePromptBuilderContext(session: DebateSession): PromptBuilderContext {
  const topic = session.topic?.refined || session.topic?.original || '(no topic)';
  const previewSouls = previewSeatSouls(session);
  const poverInfo = previewSouls.soul;
  const pov = poverInfo.pov;
  const ctx = getTaxCtx(pov);
  const lineageFrame = session.topic?.critique?.lineage_frame;
  const lineageCtx = lineageFrame && lineageFrame.length > 0 ? formatLineageContext(lineageFrame) : undefined;
  return {
    session,
    topic,
    previewSouls,
    poverInfo,
    pov,
    ctx,
    taxonomyBlock: formatTaxonomyContext(ctx, pov),
    transcript: formatTranscript(),
    lineageCtx,
  };
}

/** Generate a fully assembled prompt preview for the given prompt ID. */
export function generatePromptPreview(promptId: string): PromptPreviewResult | null {
  const session = getDebateState().activeDebate;
  if (!session) return null;

  const builder = PROMPT_BUILDERS[promptId];
  // For prompts we can't assemble (PS backend, chat, etc.), show template.
  if (!builder) return null;

  const context = makePromptBuilderContext(session);
  try {
    const { text, sections } = builder(context);
    return { text, tokenEstimate: estimateTokens(text), sections };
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
