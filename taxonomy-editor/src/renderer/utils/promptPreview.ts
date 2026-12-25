// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Generates a fully assembled prompt preview with real data from active sessions.
 * Used by the Prompt Inspector (Phase A). Mirrors the debate engine's prompt
 * assembly logic outside its normal execution flow.
 */

import { seatLabelFor } from '@lib/debate/seatInfo';
import type { TopicContext } from '@lib/topic/browser';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { listedPolicies } from './policyRegistry';
import { seatSouls, type SeatSouls } from '../hooks/useDebateStore/shared/seatSouls';
import { debaterKeys } from '../topic/personas';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../hooks/useDebateStore';
import { formatTaxonomyContext } from './taxonomyContext';
import { debatePolicyQuery } from './debatePolicyQuery'; // t/2892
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
import { campFile } from '../hooks/useTaxonomyStore/campFiles'; // t/2674 PR1

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function section(name: string, text: string): { name: string; charCount: number; tokenEstimate: number } {
  return { name, charCount: text.length, tokenEstimate: estimateTokens(text) };
}

function getTaxCtx(pov: string): TaxonomyContext {
  const state = useTaxonomyStore.getState();
  const povFile = campFile(state, pov);
  const povNodes: PovNode[] = povFile?.nodes ?? [];
  const situationNodes: SituationNode[] = state.situations?.nodes ?? [];
  const policyRegistry = listedPolicies(state.policyRegistry).map(p => ({ id: p.id, action: p.action, source_povs: p.source_povs }));
  return { povNodes, situationNodes, policyRegistry };
}

function getDebateState() {
  return useDebateStore.getState();
}

function formatTranscript(camps: TopicContext, maxEntries = 10): string {
  const { activeDebate } = getDebateState();
  if (!activeDebate?.transcript?.length) return '(no transcript yet)';
  const entries = activeDebate.transcript.slice(-maxEntries);
  return entries.map(e => {
    const label = e.speaker === 'system' ? 'System' :
      seatLabelFor(camps, e.speaker);
    return `[${label}]: ${e.content.slice(0, 500)}${e.content.length > 500 ? '...' : ''}`;
  }).join('\n\n');
}

/** The souls of the first non-user seat, which the preview shows (t/3975: its tag soul when the seat is
 *  tagged, so the inspector shows what that seat is really sent). Falls back to the accelerationist seat. */
function previewSeatSouls(session: Pick<DebateSession, 'seat_tags' | 'active_povers'>): SeatSouls {
  const first = session.active_povers?.find(p => p !== 'user');
  const seats = debaterKeys();
  const seat = seats.find(k => k === first) ?? seats[0]; // t/2749: a debater of this topic
  return seatSouls(session, seat);
}

/** Generate a fully assembled prompt preview for the given prompt ID. */
export function generatePromptPreview(promptId: string, camps: TopicContext): PromptPreviewResult | null {
  const debate = getDebateState();
  const session = debate.activeDebate;

  if (!session) return null;

  const topic = session.topic?.refined || session.topic?.original || '(no topic)';
  const previewSouls = previewSeatSouls(session);
  const poverInfo = previewSouls.soul;
  const pov = poverInfo.pov;
  const ctx = getTaxCtx(pov);
  const taxonomyBlock = formatTaxonomyContext(ctx, pov, undefined, { policyQuery: debatePolicyQuery(session), camps });
  const transcript = formatTranscript(camps);
  const sections: { name: string; charCount: number; tokenEstimate: number }[] = [];

  const lineageFrame = session.topic?.critique?.lineage_frame;
  const lineageCtx = lineageFrame && lineageFrame.length > 0 ? formatLineageContext(lineageFrame) : undefined;

  let text = '';

  try {
    switch (promptId) {
      case 'debate-clarification': {
        text = clarificationPrompt(camps, topic);
        sections.push(section('Prompt', text));
        break;
      }
      case 'debate-situation-clarification': {
        const sitNode = ctx.situationNodes[0];
        const sitContext = sitNode
          ? `[${sitNode.id}] ${sitNode.label}: ${sitNode.description}\nInterpretations:\n  Acc: ${interpretationText(sitNode.interpretations.accelerationist)}\n  Saf: ${interpretationText(sitNode.interpretations.safetyist)}\n  Skp: ${interpretationText(sitNode.interpretations.skeptic)}`
          : '(no situation node available)';
        text = situationClarificationPrompt(camps, topic, sitContext);
        sections.push(section('Prompt', text));
        break;
      }
      case 'debate-synthesis-topic': {
        text = concludingPrompt(topic, '(clarification Q&A would appear here)');
        sections.push(section('Prompt', text));
        break;
      }
      case 'debate-opening': {
        text = openingStatementPrompt(
          poverInfo.label,
          pov,
          poverInfo.personality,
          topic,
          taxonomyBlock,
          session.source_content ?? '',
          true,
          undefined, undefined, undefined, undefined, undefined,
          lineageCtx,
          previewSouls.soul, { camps, souls: previewSouls.opponentSouls },
        );
        sections.push(section('Instructions', text.slice(0, text.indexOf(taxonomyBlock))));
        sections.push(section('Taxonomy Context', taxonomyBlock));
        break;
      }
      case 'debate-response': {
        text = debateResponsePrompt(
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
          previewSouls.soul, { camps, souls: previewSouls.opponentSouls },
        );
        sections.push(section('Instructions', text.length.toString()));
        sections.push(section('Taxonomy Context', taxonomyBlock));
        sections.push(section('Transcript', transcript));
        break;
      }
      case 'debate-cross-selection': {
        const povers = session.active_povers?.filter(p => p !== 'user') ?? [];
        text = crossRespondSelectionPrompt(transcript, povers);
        sections.push(section('Prompt', text));
        break;
      }
      case 'debate-cross-respond': {
        text = crossRespondPrompt(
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
          previewSouls.soul, { camps, souls: previewSouls.opponentSouls },
        );
        sections.push(section('Taxonomy Context', taxonomyBlock));
        sections.push(section('Transcript', transcript));
        break;
      }
      case 'debate-full-synthesis': {
        text = debateSynthesisPrompt(camps, topic, transcript);
        sections.push(section('Instructions', text.slice(0, 500)));
        sections.push(section('Transcript', transcript));
        break;
      }
      case 'debate-probing': {
        text = probingQuestionsPrompt(camps, topic, transcript, []);
        sections.push(section('Prompt', text));
        break;
      }
      case 'debate-fact-check': {
        text = factCheckPrompt(camps, '(selected text)', '(context)', taxonomyBlock, '');
        sections.push(section('Taxonomy Context', taxonomyBlock));
        break;
      }
      case 'debate-compression': {
        text = contextCompressionPrompt(camps, transcript);
        sections.push(section('Transcript', transcript));
        break;
      }
      default: {
        // For prompts we can't assemble (PS backend, chat, etc.), show template
        return null;
      }
    }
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

  return {
    text,
    tokenEstimate: estimateTokens(text),
    sections,
  };
}
