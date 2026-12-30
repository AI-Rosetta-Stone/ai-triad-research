// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What a host gives the per-part debate (t/3806): each debater's viewpoint, soul and taxonomy material, and which AI
// company may be sent the draft. Browser-safe: the app and the command-line run build their RunPartDeps with these.

import { ActionableError } from '../errors.js';
import { formatTaxonomyContext, type TaxonomyContext } from '../taxonomyContext.js';
import type { TopicContext } from '../../topic/browser.js';
import type { BackendId } from '../../ai-client/types.js';
import type { PovInfo } from '../types.js';
import type { RunPartDeps } from './runPart.js';
import type { DraftTest } from './types.js';

/** The sentences the trials used for the built-in camps (t/3776). Another topic's camp gets its name alone. */
const VIEWPOINTS: Record<string, string> = {
  accelerationist: 'You hold that faster AI progress and broad access do the most good, that delay has real human costs, and that heavy regulation mostly entrenches incumbents.',
  safetyist: 'You hold that advanced AI carries serious and possibly irreversible risks, and that safeguards, verification and human control must come before deployment.',
  skeptic: 'You hold that AI claims are often hype, that the real harms are present-day ones (labor, bias, surveillance, concentrated corporate power), and that accountability matters more than speculation.',
};

/** The debaters, in the topic's camp order. `soulFor` is the host's resolved soul for a camp. */
export function draftCamps(topic: TopicContext, soulFor: (camp: string) => PovInfo): RunPartDeps['camps'] {
  return topic.camps.map(c => ({
    id: c.key as RunPartDeps['camps'][number]['id'],
    viewpoint: VIEWPOINTS[c.key] ?? `You hold the ${c.label} position.`,
    soul: soulFor(c.key),
  }));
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
      block = select(camp, matchText).then(ctx => formatTaxonomyContext(ctx, camp, undefined, { camps: topic }));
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
