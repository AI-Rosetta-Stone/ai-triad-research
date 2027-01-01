// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What a host gives the per-part debate (t/3806): each debater's viewpoint, soul and taxonomy material, and which AI
// company may be sent the draft. Browser-safe: the app and the command-line run build their RunPartDeps with these.

import { ActionableError } from '../errors.js';
import { isGeminiFlashLite } from '../flashLite.js';
import { domainPhraseOf } from '../prompts/shared-helpers.js';
import { formatTaxonomyContext, type TaxonomyContext } from '../taxonomyContext.js';
import type { TopicContext } from '../../topic/browser.js';
import type { BackendId } from '../../ai-client/types.js';
import type { ModelRegistry } from '../../ai-client/registry.js';
import type { PovInfo } from '../types.js';
import type { RunPartDeps } from './runPart.js';
import type { DraftTest } from './types.js';
import { DEFAULT_TEMPERATURE } from '../../ai-client/defaults.js';

/**
 * The temperature of every draft call, from the app and from the command (t/3936): the one the quality tests ran at.
 * Always sent: the app would otherwise fill in the last debate's. Claude models that refuse a temperature drop it.
 */
export const DRAFT_TEMPERATURE = DEFAULT_TEMPERATURE;

/** The debaters, in the topic's camp order, each opening as in an ordinary debate. `soulFor` is the host's resolved soul for a camp. */
export function draftCamps(topic: TopicContext, soulFor: (camp: string) => PovInfo): RunPartDeps['camps'] {
  return topic.camps.map(c => {
    const soul = soulFor(c.key);
    return {
      id: c.key as RunPartDeps['camps'][number]['id'],
      viewpoint: `You are ${soul.label}, an AI debater representing the ${soul.pov} perspective on ${domainPhraseOf(topic.domainPhrase)}.`,
      soul,
    };
  });
}

/**
 * The opening's block speaks of fields a draft reply does not have and stars policy actions that no one ranked. The reply
 * has one id field, taxonomy_ids (t/3810).
 */
function forDraftReply(block: string): string {
  const at = block.indexOf('=== POLICY ACTIONS');
  const body = (at < 0 ? block : block.slice(0, at)).replaceAll('taxonomy_refs', 'taxonomy_ids');
  if (at < 0) return body;
  const policies = block.slice(at)
    .replace(/^=== POLICY ACTIONS[^\n]*===/, '=== POLICY ACTIONS ===')
    .replace(/ When your argument supports[^\n]*policy_refs\./, '')
    .replace(/^\(★ = [^\n]*\)\n/m, '')
    .replace(/^★ /gm, '  ');
  return body + policies;
}

/**
 * Whether the debaters are given their matched taxonomy ideas, from the model that will run them (t/3834, PI D-337): on
 * Gemini Flash-Lite they made the debaters object to nearly every harmless provision. The value of `taxonomy` in
 * RunPartDeps and FirstLookDeps.
 */
export function draftUsesTaxonomy(model: string, registry: Pick<ModelRegistry, 'models'> | null): boolean {
  return !isGeminiFlashLite(model, registry);
}

/** More than any summary or check reply needs; a model that can write less is held to its own limit. */
const READ_MAX_TOKENS = 65_536;

/**
 * The output limit for the two calls that read a part's debate: the summary and the second reader's check (t/3862).
 * `most` is the model's `maxOutputTokens` in the registry. Without one, a thinking model can spend the provider's
 * default on thinking and be cut off; thinking counts as output. A model with no listed limit keeps the default, since
 * asking for more than it allows is refused by its provider.
 */
export function draftReadTokens(most: number | undefined): number | undefined {
  return most === undefined ? undefined : Math.min(most, READ_MAX_TOKENS);
}

/** Whether a model may run Test my draft: it passed the last test, it is offered but untested, or it is off. */
export type DraftModelAccess = 'passed' | 'untested' | 'off';

/**
 * The registry's `draft_test` mark on the debaters' model (t/3868#3). The app and the command both ask here. A model
 * with no mark, or one the registry doesn't hold (a discovered or local model), is off.
 */
export function draftModelAccess(model: string, registry: { models: readonly { id: string; draft_test?: string }[] } | null): DraftModelAccess {
  const mark = registry?.models.find(m => m.id === model)?.draft_test;
  return mark === 'passed' || mark === 'untested' ? mark : 'off';
}

/** A retired node or situation can still be in the taxonomy, marked at the start of its description. */
function current(ctx: TaxonomyContext): TaxonomyContext {
  const live = (n: { description: string }): boolean => !n.description.startsWith('[DEPRECATED');
  return { ...ctx, povNodes: ctx.povNodes.filter(live), situationNodes: ctx.situationNodes.filter(live) };
}

/**
 * The taxonomy block, laid out as in an ordinary opening. `select` is the host's own node selection for one camp,
 * matched against the text it is given (the part or the whole draft). Selected once per camp and text.
 */
export function draftGrounding(topic: TopicContext, select: (camp: string, matchText: string) => Promise<TaxonomyContext>): RunPartDeps['grounding'] {
  const seen = new Map<string, Promise<string>>();
  return (camp, matchText) => {
    const key = `${camp}\u0000${matchText}`;
    let block = seen.get(key);
    if (!block) {
      block = select(camp, matchText).then(ctx => forDraftReply(formatTaxonomyContext(current(ctx), camp, undefined, { camps: topic })));
      block.catch(() => seen.delete(key));
      seen.set(key, block);
    }
    return block;
  };
}

/** Draft text goes only to the company the author kept for the debate (t/3809). Call before the first AI call. */
export function assertDraftCompany(test: DraftTest, backend: BackendId): void {
  const allowed = test.ai_companies?.run;
  if (allowed && allowed !== backend) {
    throw new ActionableError({
      goal: 'Debate a part of the draft',
      problem: `The model is served by ${backend}, and the author kept only ${allowed} for this draft.`,
      location: 'lib/debate/draftTest/host.ts',
      nextSteps: [`Pick a ${allowed} model, or ask the author to confirm the company again.`],
    });
  }
}

/** The second company to offer the author: the other of Claude and Gemini they hold a key for. */
export function draftCheckCompany(run: BackendId, withKey: readonly BackendId[]): BackendId | undefined {
  return (['claude', 'gemini'] as const).find(b => b !== run && withKey.includes(b));
}

/**
 * How long one send of the second reading may take (t/3974): it can write far more than Gemini's default 120 seconds
 * allows. A part gets two sends in all (`ATTEMPTS`), so a caller must not also re-send one that timed out.
 */
export const DRAFT_CHECK_TIMEOUT_MS = 300_000;

/**
 * The second reader for each company that can be kept: the models the quality tests measured (t/3867; t/3971#3,
 * t/3972). Not `debateTiers.basic`, whose models were never measured for this. To move into `purposeModels`.
 */
export const DRAFT_CHECK_GEMINI_MODEL = 'gemini-3.8-flash';
export const DRAFT_CHECK_CLAUDE_MODEL = 'claude-sonnet-5-6';
const DRAFT_CHECK_MODELS: Partial<Record<BackendId, string>> = { gemini: DRAFT_CHECK_GEMINI_MODEL, claude: DRAFT_CHECK_CLAUDE_MODEL };

/**
 * The model that does the second reading (t/3793). When the author kept a second company it is that company's measured
 * model; otherwise the debate's own model. Undefined when the registry no longer lists the measured model: the list is
 * then left unchecked, and the screen says so.
 */
export function draftCheckModel(
  run: { model: string; backend: BackendId }, kept: BackendId | undefined, registry: Pick<ModelRegistry, 'models'>,
): { model: string; backend: BackendId; sameFamily: boolean } | undefined {
  const own = { model: run.model, backend: run.backend, sameFamily: true };
  if (!kept || kept === run.backend) return own;
  const other = DRAFT_CHECK_MODELS[kept];
  if (!other) return own;
  if (!registry.models.some(m => m.id === other)) {
    console.warn(`[draftTest] WARN: ${other} is not in the model registry; the list is not checked`);
    return undefined;
  }
  return { model: other, backend: kept, sameFamily: false };
}
