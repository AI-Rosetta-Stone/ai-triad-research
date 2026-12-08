// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (t/1524 C): the production draft dependency of POST /api/debates/:id/glossary/draft. The ONE draft implementation is
// Debate Engine's draftGlossaryTerm (lib/debate/glossaryPass.ts, t/1527; TL ruling); this file only supplies its inputs: the
// debate's transcript, and a `generate` that goes through generateTextByUsage('synthesis.glossary') so the call is priced by the
// usage registry, uses the caller's own key when given, and lands in the AI call log. The token usage of that call is captured so
// the route can settle the spend reservation with what the call really cost.
import { draftGlossaryTerm } from '../../../../lib/debate/glossaryPass.js';
import type { TranscriptEntry } from '../../../../lib/debate/types/session.js';
import { generateTextByUsage } from './aiBackends.js';
import { GLOSSARY_USAGE_ID, type GlossaryTokenUsage } from './glossaryDraftPrice.js';
import * as fileIO from '../storage/fileIO.js';
import { log } from '../logger.js';

export interface DraftPassArgs { debateId: string; term: string; turns: number[]; apiKey?: string }
export interface DraftPassResult { definition: string; source_turns: number[]; model: string; prompt_version: string; usage: GlossaryTokenUsage }

/** The pass produced no usable draft (the term is not in the debate, the model could not define it, or the draft failed validation). `usage` is what any model call cost. */
export class GlossaryDraftUnusable extends Error {
  readonly draftUnusable = true;
  constructor(readonly usage: GlossaryTokenUsage, readonly servedModel?: string) { super('The AI draft was not usable'); this.name = 'GlossaryDraftUnusable'; }
}

export async function draftViaSharedPass(args: DraftPassArgs): Promise<DraftPassResult> {
  const session = await fileIO.loadDebateSession(args.debateId) as { transcript?: TranscriptEntry[]; topic?: { final?: string } } | null;
  const usage: GlossaryTokenUsage = { inputTokens: 0, outputTokens: 0 };
  let servedModel = '';
  const drafted = await draftGlossaryTerm({
    transcript: session?.transcript ?? [],
    term: args.term,
    turnHint: args.turns,
    ...(session?.topic?.final ? { topic: session.topic.final } : {}),
    model: GLOSSARY_USAGE_ID,
    generate: async (prompt) => {
      const result = await generateTextByUsage(GLOSSARY_USAGE_ID, { prompt }, undefined, undefined, args.apiKey);
      usage.inputTokens += result.tokenUsage?.inputTokens ?? 0;
      usage.outputTokens += result.tokenUsage?.outputTokens ?? 0;
      servedModel = result.servedModel;
      return result.text;
    },
    warn: (operation, error, recovery) => log.api.warn({ component: 'glossary', op: 'draft', operation, err: String(error).slice(0, 200), recovery }, 'Glossary draft pass warning'),
  });
  if (!drafted) throw new GlossaryDraftUnusable(usage, servedModel || undefined);
  return { ...drafted, model: servedModel || drafted.model, usage };
}
