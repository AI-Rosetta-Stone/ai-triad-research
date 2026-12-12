// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Pure decision helpers extracted from BriefExportDialog (t/1873, t/1576). No React, no
// bridge: the dialog calls these and keeps every state setter, timer and recorder call.

import type { BriefExportJobView } from '../../bridge/types';
import type {
  ExportFormValues, FileLike, MaybeRecord, ModelSource, OptionalText, PollStep, RecordOutcome, TemplateFields,
} from './briefExportTypes';

export type { ExportFormValues, RecordOutcome, TemplateFields } from './briefExportTypes';

/** Sentinel for the model select's "Use current model" option. */
export const CURRENT = '__current__';

/** "Export failed: <reason ?? errorCode ?? unknown gate>" — the one failure sentence. */
export function failureMessage(reason?: OptionalText, errorCode?: OptionalText): string {
  return `Export failed: ${reason ?? errorCode ?? 'unknown gate'}`;
}

/** A thrown value as display text: Error.message, else String(value). */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** How a durable record settles the dialog; a missing record still counts as done. */
export function recordOutcome(rec: MaybeRecord): RecordOutcome {
  if (rec?.status === 'failed') return { phase: 'failed', error: failureMessage(rec.reason, rec.errorCode) };
  return { phase: 'done' };
}

/** What a polled job view asks the poller to do next. */
export function nextPollStep(view: BriefExportJobView): PollStep {
  if (view.status === 'done' && view.exportId) return 'finish';
  if (view.status === 'failed') return 'fail';
  return 'wait';
}

/** The verbatim failure text of a failed job view. */
export function jobFailureMessage(view: BriefExportJobView): string {
  return view.error ?? failureMessage(null, view.errorCode);
}

/** Web only: the selected stored template id, or undefined when none is selected. */
export function pickTemplateId(isElectron: boolean, selectedTemplateId: string): string | undefined {
  if (isElectron) return undefined;
  return selectedTemplateId || undefined;
}

/** Desktop passes the chosen file's bytes inline; web passes the stored template id. */
export async function resolveTemplateFields(
  templateFile: FileLike,
  isElectron: boolean,
  selectedTemplateId: string,
): Promise<TemplateFields> {
  if (templateFile && isElectron) return { templateBytes: new Uint8Array(await templateFile.arrayBuffer()) };
  return { templateId: pickTemplateId(isElectron, selectedTemplateId) };
}

/** model + provenance: the current global model, or an explicit pick. */
export function modelFields(modelChoice: string, geminiModel: string | undefined) {
  const isCurrent = modelChoice === CURRENT;
  return {
    model: isCurrent ? (geminiModel || undefined) : modelChoice,
    modelSource: (isCurrent ? 'global' : 'explicit') as ModelSource,
  };
}

/** Optional request keys, present only when they apply. */
export function optionalFields(v: ExportFormValues, t: TemplateFields) {
  return {
    ...(v.makerChecker && v.checkerModel ? { checkerModel: v.checkerModel } : {}),
    ...(v.preset === 'classroom' && !v.framingMeta ? { framingMeta: false } : {}),
    ...(t.templateId ? { templateId: t.templateId } : {}),
    // Desktop only: bytes survive IPC structured-clone; never included in web JSON body.
    ...(t.templateBytes ? { template: t.templateBytes } : {}),
  };
}

/** The createBriefExport request body. */
export function buildExportBody(v: ExportFormValues, t: TemplateFields) {
  return {
    preset: v.preset,
    ...modelFields(v.modelChoice, v.geminiModel),
    ...optionalFields(v, t),
    options: { skipNarration: v.skipNarration },
  };
}
