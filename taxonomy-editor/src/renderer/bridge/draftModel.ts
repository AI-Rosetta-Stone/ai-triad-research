// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3868: which models may run Test my draft, and what to tell the author when theirs may not. The mark is the
// registry's `draft_test`, read through the engine's helper, so the app and the command agree. The rule arrives with
// the per-part test it was measured on (DRAFT_PARTS_ENABLED).

import { ActionableError } from '@lib/debate/errors';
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

/** Refuses to create a draft debate, a copy included, on a model that may not run it: nothing is saved (t/3868). */
export function refuseOffDraft(use: string | undefined, model: string | undefined, fallback: string, show: (line: string) => void): void {
  const chosen = model || fallback;
  if (use !== 'test_draft' || !draftModelOff(chosen)) return;
  show(draftOffLine(chosen));
  throw new ActionableError({
    goal: 'Create a debate on your draft',
    problem: draftOffLine(chosen),
    location: 'bridge/draftModel.ts',
    nextSteps: ['Choose a model that may run Test my draft.'],
  });
}

/** The line for a model nobody has measured: it runs, and the author is told. */
export const draftUntestedNote = (model: string): string | undefined =>
  DRAFT_PARTS_ENABLED && draftModelAccess(model, registry()) === 'untested'
    ? `Note: we haven\u2019t tested Test my draft with ${modelName(model)}, so it may miss problems.` : undefined;

/** What the author can do about a model that is off: switch to one their keys reach, add a key for one, or for a
 *  debate that already exists, start a new one with a company that has one. */
export type DraftModelRemedy =
  | { kind: 'switch'; model: string; label: string; company?: string }
  | { kind: 'key'; companies: string }
  | { kind: 'new-debate'; companies: string };

const allowedModels = (): Registry['models'] => registry().models.filter(m => m.picker && draftModelAccess(m.id, registry()) !== 'off');
const backendOf = (model: string): string | undefined => registry().models.find(m => m.id === model)?.backend;

function companiesOf(models: Registry['models']): string {
  const names = [...new Set(models.map(m => companyName(m.backend)))];
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0]!;
}

/** For a new debate. The model's own company comes first; `company` is set only when the switch would send the draft
 *  somewhere else. */
export function draftModelRemedy(model: string, hasKey: Readonly<Record<string, boolean>>): DraftModelRemedy | undefined {
  const allowed = allowedModels();
  if (allowed.length === 0) return undefined;
  const own = backendOf(model);
  const reachable = allowed.find(m => m.backend === own && hasKey[m.backend]) ?? allowed.find(m => hasKey[m.backend]);
  if (!reachable) return { kind: 'key', companies: companiesOf(allowed) };
  return { kind: 'switch', model: reachable.id, label: modelName(reachable.id), ...(reachable.backend !== own && { company: companyName(reachable.backend) }) };
}

/** For a debate that exists: its author chose who receives the draft, so only that company's models can run it.
 *  `hasKey` null (still being asked) matters only when that company has an allowed model. */
export function existingDraftRemedy(model: string, hasKey: Readonly<Record<string, boolean>> | null): DraftModelRemedy | undefined {
  const allowed = allowedModels();
  if (allowed.length === 0) return undefined;
  const own = allowed.filter(m => m.backend === backendOf(model));
  if (own.length === 0) return { kind: 'new-debate', companies: companiesOf(allowed) };
  if (!hasKey) return undefined;
  return hasKey[own[0]!.backend] ? { kind: 'switch', model: own[0]!.id, label: modelName(own[0]!.id) } : { kind: 'key', companies: companiesOf(own) };
}
