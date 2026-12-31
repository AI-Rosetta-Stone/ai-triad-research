// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3634 (PI, D-311): a Gemini Flash-Lite debate's reflections are written by a stronger model, because Flash-Lite
// suggests almost nothing. The writing model is the registry usage below (ai-usages.json), the single place to change it.
// Desktop only. When that model can't run (no key, a spent limit, any failed call), the debate's own model writes the
// reflections instead, with a WARN, and the result records which model was unavailable so the screen can say so.
import aiUsages from '../../../../../../ai-usages.json';
import { isElectronMode } from '@bridge';
import { isGeminiFlashLite } from '@lib/debate/flashLite';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { isCancellationError } from './guards';
import { getModelRegistry } from './modelConfig';
import { draftMayCall } from '../../../bridge/draftConfinement';

/** The usage whose model writes reflections after a Flash-Lite debate. */
export const REFLECTION_USAGE = 'debate.reflection-after-flash-lite';

const writerUsage = () => (aiUsages as Record<string, { model?: unknown; maxTokens?: unknown } | undefined>)[REFLECTION_USAGE];

/** The model that should write the reflections of a debate that ran on `debateModel`. */
export function reflectionWriterModel(debateModel: string): string {
  if (!isElectronMode() || !isGeminiFlashLite(debateModel, getModelRegistry())) return debateModel;
  const model = writerUsage()?.model;
  return typeof model === 'string' && model ? model : debateModel;
}

/** The answer length allowed to the stronger writer (t/3659): the provider default cuts long reflections off. */
function writerMaxTokens(): number | undefined {
  const maxTokens = writerUsage()?.maxTokens;
  return typeof maxTokens === 'number' ? maxTokens : undefined;
}

export interface WrittenReflection {
  text: string;
  /** The model that actually wrote `text`. */
  model: string;
  /** Set when the intended writer could not run and the debate's model wrote instead. */
  unavailable_model?: string;
  /** Set when the answer ran out of room and stops part-way (t/3659). No retry: it has already been paid for. */
  cut_off?: true;
}

type Generate = (model: string, pauseOnBilling: boolean, maxTokens?: number) => Promise<{ text: string; stopReason?: string }>;

async function writeWith(generate: Generate, model: string, pauseOnBilling: boolean, maxTokens?: number): Promise<WrittenReflection> {
  const { text, stopReason } = await generate(model, pauseOnBilling, maxTokens);
  if (stopReason !== 'max_tokens') return { text, model };
  getGlobalRecorder()?.record({ type: 'ai.fallback', component: 'debate-store', level: 'warn', message: `Reflections: the answer from ${model} was cut off at its length limit` });
  console.warn(`[debate] WARN reflections: the answer from ${model} was cut off at its length limit`);
  return { text, model, cut_off: true };
}

/**
 * Run `generate` on the writing model, falling back to the debate's model. `pauseOnBilling` is false for the
 * stronger model: its spent limit must not pause a debate that can finish on its own model.
 */
export async function writeReflection(
  debateModel: string,
  generate: Generate,
  debateId: string,
  /** t/3828: the model the person picked for this run. It replaces the debate's model and the Flash-Lite writer. */
  chosen?: string,
): Promise<WrittenReflection> {
  const writer = chosen || reflectionWriterModel(debateModel);
  if (writer === debateModel) return writeWith(generate, debateModel, true);
  // t/3938: on a draft, a writer from another company would be refused, so it isn't asked.
  if (!draftMayCall(writer)) {
    getGlobalRecorder()?.record({ type: 'ai.fallback', component: 'debate-store', level: 'warn', debate_id: debateId, message: `Reflections: ${writer} is not from the company chosen for this draft; ${debateModel} writes them` });
    console.warn(`[debate] WARN reflections: ${writer} is not from this draft's company, using ${debateModel}`);
    return { ...await writeWith(generate, debateModel, true), unavailable_model: writer };
  }
  try {
    return await writeWith(generate, writer, false, writerMaxTokens());
  } catch (err) {
    if (isCancellationError(err)) throw err;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debate-store', level: 'warn', debate_id: debateId,
      message: `Reflections: ${writer} could not run; ${debateModel} writes them instead`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    console.warn(`[debate] WARN reflections: ${writer} could not run, using ${debateModel}:`, err);
    return { ...await writeWith(generate, debateModel, true), unavailable_model: writer };
  }
}
