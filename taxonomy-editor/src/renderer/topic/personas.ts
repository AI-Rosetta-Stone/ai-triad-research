// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2749 (A5a of t/2740): the personas of THIS document's topic. The host (route or IPC) resolves and validates them (t/2821); the renderer only
// receives them. Module-level for the same reason as documentTopic.ts: one renderer document serves one topic for its whole life.
//
// Three states: `bundled` (the built-in AI topic's personas compiled into the app: the state until something is bound, and the AI topic's
// fallback), `topic` (the host's answer), and `failed` (another topic whose personas could not be had: every read throws, so it never speaks as
// an AI persona).

import { resolvePoverInfo, type SoulProvenanceBrowser } from '@lib/debate/tagSoulRegistry';
import { POV_KEYS } from '@lib/debate/types';
import type { PovInfo, SpeakerId } from '@lib/debate/types';
import type { TagSelection } from '@lib/debate/types/session';
import type { TopicPersonasBody } from '../bridge/topicPersonasTypes';
import { ActionableError } from '@lib/debate/errors';
import { personaProvenance } from './personaProvenance';

type Seat = Exclude<SpeakerId, 'user'>;

/** Which pack file holds each camp's persona and variants: the key into `provenance`, which a page context cannot derive (it has no pack paths). */
export type PersonaFileIndex = Record<string, { default: string; variants: Record<string, string> }>;

/** The body of `GET /api/topic/personas` (t/2750) and of the desktop's channel (t/2751); `files` is from t/2821 and passes through both. */
export type TopicPersonas = TopicPersonasBody & { personas: { files?: PersonaFileIndex } };

export type DocumentPersonas =
  | { kind: 'bundled' }
  | { kind: 'topic'; answer: TopicPersonas; campKeys: readonly string[]; isBuiltin: boolean }
  | { kind: 'failed'; error: ActionableError };

let bound: DocumentPersonas = { kind: 'bundled' };

export function bindDocumentPersonas(next: DocumentPersonas): void {
  bound = next;
}

/** TEST ONLY. */
export function resetDocumentPersonasForTests(): void {
  bound = { kind: 'bundled' };
}

/** True when the bound personas come from a topic that is not the built-in AI one, so lib's built-in persona table must not be consulted. */
export function hasOwnPersonas(): boolean {
  return bound.kind === 'failed' || (bound.kind === 'topic' && !bound.isBuiltin);
}

/** Every debater of the document's topic, in manifest order. */
export function debaterKeys(): readonly Seat[] {
  return bound.kind === 'topic' ? (bound.campKeys as readonly Seat[]) : (POV_KEYS as readonly Seat[]);
}

function missing(speaker: string, problem: string, code: string): ActionableError {
  return new ActionableError({
    goal: `Load the persona of camp ${speaker}`,
    problem,
    location: 'src/renderer/topic/personas.ts topicPersona',
    nextSteps: ['Check the persona files that the topic\'s manifest names, then reload the page.'],
    code,
  });
}

/** The persona a speaker uses: the tag variant's when tagged, else the camp's default. Label and pov are always the default's (t/3988). */
export function topicPersona(speaker: Seat, tagSelection?: TagSelection): { soul: PovInfo; soulProvenance: SoulProvenanceBrowser | undefined } {
  if (bound.kind === 'bundled') return resolvePoverInfo(speaker, tagSelection);
  if (bound.kind === 'failed') throw bound.error;
  const { personas } = bound.answer;
  const base = personas.defaults[speaker];
  if (!base) throw missing(speaker, `The topic has no persona for camp '${speaker}'.`, 'persona_file_absent');
  const variant = tagSelection ? personas.variants[speaker]?.[tagSelection.tag] : undefined;
  if (tagSelection && !variant) {
    // Same opening words as the bundled registry's error: SoulDocDialog tells 'not found' from 'failed to load' by them.
    throw missing(speaker, `Tag soul not found in registry: ${speaker}:${tagSelection.tag}`, 'persona_file_absent');
  }
  const soul: PovInfo = variant ? { ...variant, label: base.label, pov: base.pov } : base;
  const provenance = personaProvenance(personas, speaker, tagSelection?.tag);
  return { soul, soulProvenance: provenance as SoulProvenanceBrowser | undefined };
}
