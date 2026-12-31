// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2447 (PI bug): right-click > Fact check ran on `getConfiguredModel()`, the user's SELECTED model, so a user whose selection is a Claude model but who only has a free
// Gemini key got "No API key configured for Claude (Anthropic)". The fact check now resolves its model from its registry usage (ai-usages.json: `debate.evidence-search`,
// the usage tagged `fact-check`; a Gemini model, which the free tier covers), the way other features do; the model's backend comes from the registry, never from its id.
// If that backend has no key, it falls back to the user's selected model (a backend the user DID configure), with a WARN, and only fails when neither can run it, with an
// error that names the keys that would.
import aiUsages from '../../../../../../ai-usages.json';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { ActionableError } from '@lib/debate/errors';
import { resolveBackend } from '@lib/ai-client/registry';
import { getModelRegistry } from './modelConfig';
import { draftMayCall } from '../../../bridge/draftConfinement';

/** The usage whose model the fact check runs on (its tags include `fact-check`; ai-usages.json is the single source of truth). */
export const FACT_CHECK_USAGE = 'debate.evidence-search';

/** The fact check's registry model, or undefined when the usage is absent (the selected model is then the only candidate). */
export function factCheckUsageModel(): string | undefined {
  const usage = (aiUsages as Record<string, { model?: unknown } | undefined>)[FACT_CHECK_USAGE];
  return typeof usage?.model === 'string' && usage.model ? usage.model : undefined;
}

/** The models to try, in order: the registry's, then the user's selected one (deduplicated). */
export function factCheckModelCandidates(selected: string): string[] {
  const usage = factCheckUsageModel();
  if (!usage || usage === selected) return [selected];
  // t/3938: on a draft, a model from another company would be refused, and only a missing key moves on to the next one.
  return draftMayCall(usage) ? [usage, selected] : [selected];
}

/** A refusal for a missing key: the server says "No API key configured for <backend>"; the desktop says "No <backend> API key configured" (t/3609). */
export function isMissingKeyError(err: unknown): boolean {
  const e = err as { problem?: unknown; message?: unknown } | null;
  const text = `${typeof e?.problem === 'string' ? e.problem : ''} ${typeof e?.message === 'string' ? e.message : ''}`;
  return /No (?:\w+ )?API key configured/i.test(text);
}

const BACKEND_NAMES: Record<string, string> = { gemini: 'Gemini', claude: 'Claude', groq: 'Groq', openai: 'OpenAI', ollama: 'Ollama' };
const backendName = (model: string): string => {
  const b = resolveBackend(model, getModelRegistry());
  return BACKEND_NAMES[b] ?? String(b);
};

/**
 * Run `run(model)` on the fact check's models in order. A missing-key refusal on a candidate that is not the last moves to the next with a WARN; a missing-key refusal
 * on the last throws an error that names every key that would work; any other error is the caller's (never retried here).
 */
export async function runFactCheckWithKeyFallback<T>(selected: string, run: (model: string) => Promise<T>): Promise<T> {
  const candidates = factCheckModelCandidates(selected);
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    try {
      return await run(model);
    } catch (err) {
      if (!isMissingKeyError(err)) throw err;
      if (i < candidates.length - 1) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'debate-store', level: 'warn',
          message: `Fact check: no API key for ${backendName(model)} (${model}); trying ${candidates[i + 1]} instead`,
        });
        continue;
      }
      const names = [...new Set(candidates.map(backendName))];
      throw new ActionableError({
        goal: 'Fact check the selected text',
        problem: `No API key is configured for ${names.join(' or ')}, so the fact check cannot run.`,
        location: 'factCheckModel.runFactCheckWithKeyFallback',
        nextSteps: [`Add a ${names[0]} key in Settings → API Keys (the fact check runs on ${names[0]} by default; a free Gemini key is enough)`, ...(names.length > 1 ? [`Or add a ${names[names.length - 1]} key, the model you selected`] : [])],
      });
    }
  }
  /* unreachable: candidates is never empty */
  throw new Error('Fact check: no model to run');
}
