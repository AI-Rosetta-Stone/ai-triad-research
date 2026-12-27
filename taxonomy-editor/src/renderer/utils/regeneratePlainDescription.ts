// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { vernacularPrompt, VERNACULAR_MODEL, VERNACULAR_TEMPERATURE, VERNACULAR_TIMEOUT, VERNACULAR_VERSION } from '../prompts/vernacular';
import { ActionableError } from '@lib/debate/errors';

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

/** Whether Regenerate is off: a description being written right now, or a hand-fixed one. A missing one can be written. */
export function isRegenerateDisabled(writing: boolean, provenance: PlainDescriptionProvenance): boolean {
  return writing || isProtectedPlainDescription(provenance);
}

/**
 * The plain version of a full description, as the fields to store. A very short or deprecated text is its own plain version.
 * Throws when the call fails or returns nothing, so the caller can say so on the idea (t/3561).
 */
export async function writePlainDescription(description: string): Promise<PlainDescriptionUpdates> {
  if (description.length < MIN_DESCRIPTION_LENGTH || description.startsWith('[DEPRECATED]')) {
    return { plain_description: description, plain_description_version: null, plain_description_provenance: null };
  }
  const { api } = await import('@bridge');
  const result = await api.generateText(vernacularPrompt(description), VERNACULAR_MODEL, VERNACULAR_TIMEOUT, VERNACULAR_TEMPERATURE);
  const text = result.text?.trim();
  if (!text) {
    throw new ActionableError({
      goal: 'Write a plain version of the description',
      problem: 'The model returned an empty reply',
      location: 'regeneratePlainDescription.writePlainDescription',
      nextSteps: ['Press Regenerate to try again'],
    });
  }
  return { plain_description: text, plain_description_version: VERNACULAR_VERSION, plain_description_provenance: 'ai-generated' };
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
