/**
 * A seat's display facts from the debate's topic (t/2878, A4.2a). The built-in AI topic keeps the code table (POVER_INFO) byte for byte; another topic's camps
 * come from its own context, never from the AI table, so a pack camp named `skeptic` is labelled by its pack.
 */
import { POVER_INFO, type PovInfo } from './types.js';
import { ActionableError } from './errors.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';

export interface SeatInfo { label: string; pov: string; personality?: string }

export const isBuiltinTopic = (topic: Pick<CampSlice, 'id'>): boolean => topic.id === BUILTIN_AI_CONTEXT.id;

/** Seat id to its info: the AI table for the built-in topic, the topic's camps (label, key) for another. */
export function seatInfoFor(topic: CampSlice): Record<string, SeatInfo> {
  if (isBuiltinTopic(topic)) return POVER_INFO as Record<string, SeatInfo>;
  return Object.fromEntries(topic.camps.map(c => [c.key, { label: c.label, pov: c.key }]));
}

/** A seat's label under the topic; the id itself when the topic has no such seat (the user, a retired id). */
export function seatLabelFor(topic: CampSlice, speaker: string): string {
  return seatInfoFor(topic)[speaker]?.label ?? speaker;
}

/** The code table's soul for a seat: only the built-in AI topic falls back to it; another topic's seat must have been resolved from its pack. */
export function builtinSoulFor(topic: CampSlice, poverId: string): PovInfo {
  if (!isBuiltinTopic(topic)) {
    throw new ActionableError({
      goal: 'Read a seat persona',
      problem: `seat "${poverId}" has no resolved persona for topic "${topic.id}", and the built-in table belongs to the AI topic only`,
      location: 'seatInfo.builtinSoulFor',
      nextSteps: ['Pass config.personas (resolvePackPersonas of the topic) so every active seat is resolved from its pack.'],
      code: 'persona_not_resolved',
    });
  }
  return POVER_INFO[poverId as keyof typeof POVER_INFO];
}
