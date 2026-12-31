// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3868: which models may run Test my draft, and what to tell the author when theirs may not. The mark is the
// registry's `draft_test`, read through the engine's helper, so the app and the command agree. The rule arrives with
// the per-part test it was measured on (DRAFT_PARTS_ENABLED).

import { draftModelAccess } from '@lib/debate/draftTest/host';
import aiModelsRegistry from '../../../../ai-models.json';
import { DRAFT_PARTS_ENABLED } from '../components/debate/draftParts.flag';

interface Registry {
  backends: { id: string; label: string }[];
  models: { id: string; label?: string; backend: string; draft_test?: string; picker?: unknown }[];
}
const registry = (): Registry => aiModelsRegistry as unknown as Registry;

const companyName = (backend: string): string => registry().backends.find(b => b.id === backend)?.label ?? backend;
const modelName = (id: string): string => registry().models.find(m => m.id === id)?.label ?? id;

/** True when this model may not run a draft debate. */
export const draftModelOff = (model: string): boolean => DRAFT_PARTS_ENABLED && draftModelAccess(model, registry()) === 'off';

/** The first of a draft debate's debater models that may not run it. */
export const offDraftModel = (models: readonly (string | undefined)[]): string | undefined =>
  models.find((m): m is string => !!m && draftModelOff(m));

export const draftOffLine = (model: string): string => `Test my draft is turned off for ${modelName(model)}.`;

/** The line for a model nobody has measured: it runs, and the author is told. */
export const draftUntestedNote = (model: string): string | undefined =>
  DRAFT_PARTS_ENABLED && draftModelAccess(model, registry()) === 'untested'
    ? `Note: we haven\u2019t tested Test my draft with ${modelName(model)}, so it may miss problems.` : undefined;

/** What the author can do about a model that is off: switch to one their keys reach, or add a key for one. */
export type DraftModelRemedy =
  | { kind: 'switch'; model: string; label: string; company?: string }
  | { kind: 'key'; companies: string };

/** `company` is set only when the switch would send the draft somewhere else. */
export function draftModelRemedy(model: string, hasKey: Readonly<Record<string, boolean>>): DraftModelRemedy | undefined {
  const { models } = registry();
  const allowed = models.filter(m => m.picker && draftModelAccess(m.id, registry()) !== 'off');
  if (allowed.length === 0) return undefined;
  const reachable = allowed.find(m => hasKey[m.backend]);
  if (reachable) {
    const moves = models.find(m => m.id === model)?.backend !== reachable.backend;
    return { kind: 'switch', model: reachable.id, label: modelName(reachable.id), ...(moves && { company: companyName(reachable.backend) }) };
  }
  const names = [...new Set(allowed.map(m => companyName(m.backend)))];
  return { kind: 'key', companies: names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0]! };
}
