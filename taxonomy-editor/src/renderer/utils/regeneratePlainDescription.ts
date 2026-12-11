// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { vernacularPrompt, VERNACULAR_MODEL, VERNACULAR_TEMPERATURE, VERNACULAR_TIMEOUT, VERNACULAR_VERSION } from '../prompts/vernacular';
import type { Pov } from '../types/taxonomy';

const MIN_DESCRIPTION_LENGTH = 20;

/** Who last wrote `plain_description` (t/1897): the optional node field, same values as lib/debate/taxonomyTypes.ts. */
export type PlainDescriptionProvenance = 'human-edited' | 'agent-corrected' | 'ai-generated' | null | undefined;

export interface PlainDescriptionUpdates {
  plain_description: string | null;
  plain_description_version: string | null;
  plain_description_provenance: 'ai-generated' | null;
}

/** A hand-fixed plain description (a person's or an agent's correction): Regenerate must not overwrite it (t/1898, the UI half of t/1897). */
export function isProtectedPlainDescription(provenance: PlainDescriptionProvenance): boolean {
  return provenance === 'human-edited' || provenance === 'agent-corrected';
}

/** Whether Regenerate is off: a description still being generated (null) or a hand-fixed one. */
export function isRegenerateDisabled(plainDescription: string | null | undefined, provenance: PlainDescriptionProvenance): boolean {
  return plainDescription === null || isProtectedPlainDescription(provenance);
}

/** Why the Regenerate button is off for a protected description; undefined when it is allowed. */
export function regenerateBlockedReason(provenance: PlainDescriptionProvenance): string | undefined {
  return isProtectedPlainDescription(provenance)
    ? 'This plain description was fixed by hand, so Regenerate would overwrite the fix. Edit the formal description to replace it.'
    : undefined;
}

export async function regeneratePlainDescription(
  nodeId: string,
  description: string,
  updateNode: (updates: PlainDescriptionUpdates) => void,
  provenance?: PlainDescriptionProvenance,
): Promise<void> {
  if (isProtectedPlainDescription(provenance)) return; // t/1898: never overwrite a hand-fixed description, from a click or an automatic trigger
  if (!description || description.length < MIN_DESCRIPTION_LENGTH || description.startsWith('[DEPRECATED]')) {
    updateNode({ plain_description: description || null, plain_description_version: null, plain_description_provenance: null });
    return;
  }

  try {
    const { api } = await import('@bridge');
    const result = await api.generateText(
      vernacularPrompt(description),
      VERNACULAR_MODEL,
      VERNACULAR_TIMEOUT,
      VERNACULAR_TEMPERATURE,
    );
    if (result.text) {
      const text = result.text;
      updateNode({ plain_description: text.trim(), plain_description_version: VERNACULAR_VERSION, plain_description_provenance: 'ai-generated' });
    }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'regenerate-plain-description',
      level: 'warn',
      message: `Plain description generation failed for ${nodeId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

export function triggerPovNodeRegeneration(
  pov: Pov,
  nodeId: string,
  description: string,
  updatePovNode: (pov: Pov, nodeId: string, updates: PlainDescriptionUpdates) => void,
  provenance?: PlainDescriptionProvenance,
): void {
  void regeneratePlainDescription(nodeId, description, (updates) => updatePovNode(pov, nodeId, updates), provenance);
}

export async function generatePlainPreview(description: string): Promise<string | null> {
  if (!description || description.length < MIN_DESCRIPTION_LENGTH || description.startsWith('[DEPRECATED]')) {
    return description || null;
  }
  try {
    const { api } = await import('@bridge');
    const result = await api.generateText(
      vernacularPrompt(description),
      VERNACULAR_MODEL,
      VERNACULAR_TIMEOUT,
      VERNACULAR_TEMPERATURE,
    );
    return result.text?.trim() ?? null;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'generate-plain-preview',
      level: 'warn',
      message: 'On-demand plain preview generation failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return null;
  }
}

export function triggerSituationNodeRegeneration(
  nodeId: string,
  description: string,
  updateSituationNode: (nodeId: string, updates: PlainDescriptionUpdates) => void,
  provenance?: PlainDescriptionProvenance,
): void {
  void regeneratePlainDescription(nodeId, description, (updates) => updateSituationNode(nodeId, updates), provenance);
}
