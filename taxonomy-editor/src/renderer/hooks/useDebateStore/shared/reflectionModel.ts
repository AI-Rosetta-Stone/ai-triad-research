// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3634 (PI, D-311): a Gemini Flash-Lite debate's reflections are written by a stronger model, because Flash-Lite
// suggests almost nothing. The writing model is the registry usage below (ai-usages.json), the single place to change it.
// Desktop only. When that model can't run (no key, a spent limit, any failed call), the debate's own model writes the
// reflections instead, with a WARN, and the result records which model was unavailable so the screen can say so.
import aiUsages from '../../../../../../ai-usages.json';
import { isElectronMode } from '@bridge';
import { resolveBackend } from '@lib/ai-client/registry';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { isCancellationError } from './guards';
import { getModelRegistry } from './modelConfig';

/** The usage whose model writes reflections after a Flash-Lite debate. */
export const REFLECTION_USAGE = 'debate.reflection-after-flash-lite';

const isGeminiFlashLite = (model: string): boolean =>
  resolveBackend(model, getModelRegistry()) === 'gemini' && /-flash-lite(-|$)/.test(model);

/** The model that should write the reflections of a debate that ran on `debateModel`. */
export function reflectionWriterModel(debateModel: string): string {
  if (!isElectronMode() || !isGeminiFlashLite(debateModel)) return debateModel;
  const usage = (aiUsages as Record<string, { model?: unknown } | undefined>)[REFLECTION_USAGE];
  return typeof usage?.model === 'string' && usage.model ? usage.model : debateModel;
}

export interface WrittenReflection {
  text: string;
  /** The model that actually wrote `text`. */
  model: string;
  /** Set when the intended writer could not run and the debate's model wrote instead. */
  unavailable_model?: string;
}

/**
 * Run `generate` on the writing model, falling back to the debate's model. `pauseOnBilling` is false for the
 * stronger model: its spent limit must not pause a debate that can finish on its own model.
 */
export async function writeReflection(
  debateModel: string,
  generate: (model: string, pauseOnBilling: boolean) => Promise<{ text: string }>,
  debateId: string,
): Promise<WrittenReflection> {
  const writer = reflectionWriterModel(debateModel);
  if (writer === debateModel) return { text: (await generate(debateModel, true)).text, model: debateModel };
  try {
    return { text: (await generate(writer, false)).text, model: writer };
  } catch (err) {
    if (isCancellationError(err)) throw err;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debate-store', level: 'warn', debate_id: debateId,
      message: `Reflections: ${writer} could not run; ${debateModel} writes them instead`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    console.warn(`[debate] WARN reflections: ${writer} could not run, using ${debateModel}:`, err);
    return { text: (await generate(debateModel, true)).text, model: debateModel, unavailable_model: writer };
  }
}
