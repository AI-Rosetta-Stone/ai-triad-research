// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3823: while a debate on the author's own draft is open (`use: 'test_draft'`), no call may move that
 * text to another company. Both bridges pass every call through here, so a new call site cannot skip it:
 * generation carries `noFallback`, embedding and node selection carry `localOnly`, and calls that take
 * neither option are refused. Generation is also refused for a model whose company (from the registry,
 * never the id prefix) is not one the author chose for this debate.
 */

import { ActionableError } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { resolveBackend, type ModelRegistry } from '@lib/ai-client/registry';
import aiModelsRegistry from '../../../../ai-models.json';
import { DRAFT_NEEDS_KEY_TO_RUN } from './draftFreeTier';
import type { AppAPI } from './types';

/** What of the open debate decides where its draft may go. */
export interface ConfinableDebate {
  id?: string;
  use?: string;
  debate_model?: string;
  speaker_models?: object;
  stage_models?: object;
  draft_test?: { ai_companies?: { run?: string; check?: string } };
}

let openDebate: () => ConfinableDebate | null = () => null;

/** The debate store says which debate is open. */
export function setDraftConfinement(debate: () => ConfinableDebate | null): void {
  openDebate = debate;
}

/** True for a debate made from the author's own draft. */
export const isDraftDebate = (debate: ConfinableDebate | null | undefined): boolean =>
  !!debate && (debate.use === 'test_draft' || !!debate.draft_test);

const openDraft = (): ConfinableDebate | null => {
  const debate = openDebate();
  return debate && isDraftDebate(debate) ? debate : null;
};

/** The `use` for a debate made from this one: a copy of a draft carries the draft, so it keeps the rule. */
export const copyUse = <U extends string>(source: (ConfinableDebate & { use?: U }) | null | undefined): U | 'test_draft' | undefined =>
  isDraftDebate(source) ? 'test_draft' : source?.use;

/** Draft debates whose work is still running, though the author may have opened something else. */
const running = new Set<{ debate: ConfinableDebate }>();

function draftsInForce(): ConfinableDebate[] {
  const open = openDraft();
  return [...(open ? [open] : []), ...[...running].map(h => h.debate).filter(d => !open || d.id !== open.id)];
}

/** Keep the open draft's rule on until `work` settles, however the author moves around meanwhile. */
export function holdDraftWork<T>(work: T): T {
  const debate = openDraft();
  const pending = work as unknown as PromiseLike<unknown> & { finally?: (done: () => void) => unknown };
  if (!debate || typeof pending?.finally !== 'function') return work;
  const hold = { debate };
  running.add(hold);
  return pending.finally(() => { running.delete(hold); }) as T;
}

/** {@link holdDraftWork} for a function. */
export const holdingDraftWork = <A extends unknown[], R>(fn: (...args: A) => R) =>
  (...args: A): R => holdDraftWork(fn(...args));

export const isDraftConfined = (): boolean => draftsInForce().length > 0;

/** The company that answers for a model; `undefined` when the registry does not know it. */
function companyOf(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const registry = aiModelsRegistry as unknown as Pick<ModelRegistry, 'models'>;
  const entry = registry.models.find(m => m.id === model);
  if (entry) return entry.backend;
  // A model found on the author's own Ollama server: the run-time list answers, or throws if it never saw it.
  if (!model.startsWith('ollama:')) return undefined;
  try { return resolveBackend(model, registry); } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-confinement', level: 'warn', message: `"${model}" is not a model found on your Ollama server, so it is treated as unknown`, error: { name: (err as Error).name, message: String(err), stack: (err as Error).stack } });
    return undefined;
  }
}

function chose(debate: ConfinableDebate, company: string): boolean {
  const models = [debate.debate_model, ...Object.values(debate.speaker_models ?? {}), ...Object.values(debate.stage_models ?? {})] as (string | undefined)[];
  return [...models.map(companyOf), debate.draft_test?.ai_companies?.run, debate.draft_test?.ai_companies?.check].includes(company);
}

/** True unless a draft debate is in force and the model belongs to a company its author did not choose. */
export function draftMayCall(model: string | undefined): boolean {
  const drafts = draftsInForce();
  if (drafts.length === 0) return true;
  const company = companyOf(model);
  return company !== undefined && drafts.every(debate => chose(debate, company));
}

/** Calls with no option that keeps them to one company. Refused on both builds. */
export const ALWAYS_OFF = ['generateTextWithSearch', 'fetchClaimAttribution', 'chatSyntheticStatements', 'generateNewsReport', 'draftGlossaryTerm', 'findSimilarEntities', 'runDebateRoundTitles', 'pickDebateLeadImage', 'runEvidenceQbaf', 'createBriefExport'] as const;
/** Calls kept to the chosen company by an option or a model check. */
export const KEPT_TO_COMPANY = ['generateText', 'computeEmbeddings', 'computeQueryEmbedding', 'fetchRelevantNodes'] as const;

function refuse(method: string): Promise<never> {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-confinement', level: 'warn', message: `Refused "${method}" for a debate on a draft` });
  return Promise.reject(new ActionableError({
    goal: 'Keep your draft with the AI company you chose',
    problem: 'This step is off for a debate on your own draft, because it could send the draft to another company.',
    location: `bridge/draftConfinement (${method})`,
    nextSteps: ['Use this on a debate that is not testing a draft.'],
  }));
}

function refuseFreeTier(): Promise<never> {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-confinement', level: 'warn', message: 'Refused a draft debate\'s call without the reader\'s own key' });
  return Promise.reject(new ActionableError({
    goal: 'Keep your draft off the free service',
    problem: DRAFT_NEEDS_KEY_TO_RUN,
    location: 'bridge/draftConfinement (generateText)',
    nextSteps: ['Add your own AI key in Settings.'],
  }));
}

/** `alsoOff`: further calls this build sends to another company (the website's claim-relation check).
 *  `mayGenerate`: the website's check that the reader has a key of their own (t/3859). */
export function confineDraftCalls(api: AppAPI, alsoOff: readonly (keyof AppAPI)[] = [], mayGenerate?: (company?: string) => Promise<boolean>): AppAPI {
  const confined: AppAPI = {
    ...api,
    generateText: (prompt, model, timeoutMs, temperature, opts) => {
      if (!isDraftConfined()) return api.generateText(prompt, model, timeoutMs, temperature, opts);
      if (!draftMayCall(model)) return refuse(`generateText with ${model ?? 'no model named'}`);
      const send = () => api.generateText(prompt, model, timeoutMs, temperature, { ...opts, noFallback: true });
      return mayGenerate ? mayGenerate(companyOf(model)).then(ok => (ok ? send() : refuseFreeTier())) : send();
    },
    computeEmbeddings: (texts, ids, options) => isDraftConfined()
      ? api.computeEmbeddings(texts, ids, { ...options, localOnly: true })
      : api.computeEmbeddings(texts, ids, options),
    computeQueryEmbedding: (text, options) => isDraftConfined()
      ? api.computeQueryEmbedding(text, { ...options, localOnly: true })
      : api.computeQueryEmbedding(text, options),
    fetchRelevantNodes: payload => api.fetchRelevantNodes(isDraftConfined() ? { ...payload, localOnly: true } : payload),
  };
  const table = confined as unknown as Record<string, (...args: unknown[]) => unknown>;
  for (const method of [...ALWAYS_OFF, ...alsoOff]) {
    const call = table[method];
    if (call) table[method] = (...args) => (isDraftConfined() ? refuse(method) : call(...args));
  }
  return confined;
}
