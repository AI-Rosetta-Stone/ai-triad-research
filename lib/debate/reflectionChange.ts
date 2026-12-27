// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * What kind of change a reflection proposes, how strongly, and which parts of the
 * item it takes out or puts in (t/3552, D-296).
 *
 * All fields are optional: saved debates and small local models leave them out.
 * A missing or unknown value stays absent ("not stated"); it is never guessed.
 *
 * Renderer-reachable: must stay fs-free.
 */

import { getGlobalRecorder } from '../flight-recorder/index.js';

export const REFLECTION_CHANGE_KINDS = [
  'more_specific',
  'more_general',
  'add_condition',
  'reword',
  'new_item',
  'retire',
] as const;
export type ReflectionChangeKind = (typeof REFLECTION_CHANGE_KINDS)[number];

/** Weakest first: the order is meaningful. */
export const REFLECTION_STRENGTHS = [
  'slightly_improve',
  'missed_something',
  'partly_wrong',
  'wrong',
] as const;
export type ReflectionStrength = (typeof REFLECTION_STRENGTHS)[number];

export interface ReflectionScopeChange {
  change: 'removed' | 'added';
  /** The part of the item's scope taken out or put in. */
  part: string;
  /** Argument-network claim that justifies it, e.g. "AN-12". */
  claim_id?: string;
}

export interface ReflectionChangeFields {
  change_kind?: ReflectionChangeKind;
  strength?: ReflectionStrength;
  /** The model's reason for the strength, in its words. */
  strength_reason?: string;
  scope_changes?: ReflectionScopeChange[];
}

/** "Partly wrong", "partly-wrong" and "partly_wrong" are one value. */
function canonical(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function warnUnreadable(field: string, value: unknown, context: string): void {
  const shown = JSON.stringify(value)?.slice(0, 200);
  const message = `[reflection-change] ${context}: unreadable ${field} ${shown}; treated as not stated`;
  console.warn(message);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'reflection-change', level: 'warn', message,
    data: { field, value: shown, context },
  });
}

function readOneOf<T extends string>(allowed: readonly T[], value: unknown, field: string, context: string): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const found = typeof value === 'string' ? allowed.find(a => a === canonical(value)) : undefined;
  if (!found) warnUnreadable(field, value, context);
  return found;
}

function readScopeChange(value: unknown): ReflectionScopeChange | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { change, part, claim_id } = value as Record<string, unknown>;
  if ((change !== 'removed' && change !== 'added') || typeof part !== 'string' || !part.trim()) return undefined;
  return {
    change,
    part: part.trim(),
    ...(typeof claim_id === 'string' && claim_id.trim() ? { claim_id: claim_id.trim() } : {}),
  };
}

function readScopeChanges(value: unknown, context: string): ReflectionScopeChange[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    warnUnreadable('scope_changes', value, context);
    return undefined;
  }
  const read = value.map(readScopeChange);
  const unreadable = value.filter((_, i) => read[i] === undefined);
  if (unreadable.length > 0) warnUnreadable('scope_changes entry', unreadable, context);
  const kept = read.filter((c): c is ReflectionScopeChange => c !== undefined);
  // An empty list from the model says "no part changes"; a list with nothing readable says nothing.
  return kept.length > 0 || value.length === 0 ? kept : undefined;
}

/**
 * Read the change fields off one proposed edit as the model returned it. Only fields
 * that could be read are present on the result, so it can be spread onto the edit.
 *
 * @param context names the edit in warnings, e.g. "safetyist saf-intentions-161".
 */
export function readReflectionChange(raw: unknown, context: string): ReflectionChangeFields {
  if (typeof raw !== 'object' || raw === null) return {};
  const r = raw as Record<string, unknown>;
  const change_kind = readOneOf(REFLECTION_CHANGE_KINDS, r.change_kind, 'change_kind', context);
  const strength = readOneOf(REFLECTION_STRENGTHS, r.strength, 'strength', context);
  const strength_reason = typeof r.strength_reason === 'string' && r.strength_reason.trim()
    ? r.strength_reason.trim()
    : undefined;
  const scope_changes = readScopeChanges(r.scope_changes, context);
  return {
    ...(change_kind ? { change_kind } : {}),
    ...(strength ? { strength } : {}),
    ...(strength_reason ? { strength_reason } : {}),
    ...(scope_changes ? { scope_changes } : {}),
  };
}
