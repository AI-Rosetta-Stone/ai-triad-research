// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3823: while a debate on the author's own draft is open (`use: 'test_draft'`), no call may move that
 * text to another company. Both bridges pass every call through here, so a new call site cannot skip it:
 * generation carries `noFallback`, embedding and node selection carry `localOnly`, and calls that take
 * neither option are refused.
 */

import { ActionableError } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { AppAPI } from './types';

let openDebateIsDraft: () => boolean = () => false;

/** The debate store says whether the open debate is one made from the author's draft. */
export function setDraftConfinement(isDraft: () => boolean): void {
  openDebateIsDraft = isDraft;
}

export const isDraftConfined = (): boolean => openDebateIsDraft();

/** Calls with no option that keeps them to one company. Refused on both builds. */
const ALWAYS_OFF = ['generateTextWithSearch', 'fetchClaimAttribution', 'chatSyntheticStatements', 'generateNewsReport', 'draftGlossaryTerm', 'findSimilarEntities'] as const;

function refuse(method: string): Promise<never> {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-confinement', level: 'warn', message: `Refused "${method}" for a debate on a draft` });
  return Promise.reject(new ActionableError({
    goal: 'Keep your draft with the AI company you chose',
    problem: 'This step is off for a debate on your own draft, because it could send the draft to another company.',
    location: `bridge/draftConfinement (${method})`,
    nextSteps: ['Use this on a debate that is not testing a draft.'],
  }));
}

/** `alsoOff`: further calls this build sends to another company (the website's claim-relation check). */
export function confineDraftCalls(api: AppAPI, alsoOff: readonly (keyof AppAPI)[] = []): AppAPI {
  const confined: AppAPI = {
    ...api,
    generateText: (prompt, model, timeoutMs, temperature, opts) => openDebateIsDraft()
      ? api.generateText(prompt, model, timeoutMs, temperature, { ...opts, noFallback: true })
      : api.generateText(prompt, model, timeoutMs, temperature, opts),
    computeEmbeddings: (texts, ids, options) => openDebateIsDraft()
      ? api.computeEmbeddings(texts, ids, { ...options, localOnly: true })
      : api.computeEmbeddings(texts, ids, options),
    computeQueryEmbedding: (text, options) => openDebateIsDraft()
      ? api.computeQueryEmbedding(text, { ...options, localOnly: true })
      : api.computeQueryEmbedding(text, options),
    fetchRelevantNodes: payload => api.fetchRelevantNodes(openDebateIsDraft() ? { ...payload, localOnly: true } : payload),
  };
  const table = confined as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const method of [...ALWAYS_OFF, ...alsoOff]) {
    const call = table[method];
    if (call) table[method] = (...args) => (openDebateIsDraft() ? refuse(method) : call(...args));
  }
  return confined;
}
