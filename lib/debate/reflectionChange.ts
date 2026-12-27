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
import type { ReflectionNodeHistory } from './prompts/reflectionScoped.js';
import { readTestingFigures } from './testingFigures.js';
import type { PovNode } from './taxonomyTypes.js';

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

/** An "Encompasses" entry the edit takes out, and the claim that defeated it. */
export interface ReflectionScopeRemoval {
  entry: string;
  defeated_by?: string;
}

/** An "Encompasses" entry the edit puts in, and the claim that showed it. */
export interface ReflectionScopeAddition {
  entry: string;
  shown_by?: string;
}

export interface ReflectionScopeChanges {
  removed: ReflectionScopeRemoval[];
  added: ReflectionScopeAddition[];
}

export interface ReflectionChangeFields {
  change_kind?: ReflectionChangeKind;
  strength?: ReflectionStrength;
  /** The model's reason for the strength, in its words. */
  strength_reason?: string;
  scope_changes?: ReflectionScopeChanges;
}

/** "Partly wrong", "partly-wrong" and "partly_wrong" are one value. */
function canonical(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/** The disposition and edit type the rest of the reflection flow uses. The scoped instructions ask only for change_kind. */
export function reflectionEditKind(kind: ReflectionChangeKind):
  { disposition: 'edit_existing' | 'propose_new'; edit_type?: 'revise' | 'qualify' | 'deprecate' } {
  if (kind === 'new_item') return { disposition: 'propose_new' };
  const edit_type = kind === 'retire' ? 'deprecate' : kind === 'add_condition' ? 'qualify' : 'revise';
  return { disposition: 'edit_existing', edit_type };
}

export interface CheckedReflectionEdit extends ReflectionChangeFields {
  node_id?: string;
  proposed_edges?: { target_node_id?: string; edge_type?: string }[];
}

function editMismatches(e: ReflectionChangeFields): string[] {
  const { change_kind: kind, strength, scope_changes: scope } = e;
  const found: string[] = [];
  const not = (allowed: ReflectionStrength[]) => strength !== undefined && !allowed.includes(strength);
  if (kind === 'more_specific' && not(['partly_wrong', 'wrong'])) found.push(`more_specific removes a part, but the strength is ${strength}`);
  if (kind === 'retire' && not(['wrong'])) found.push(`retire, but the strength is ${strength}`);
  if (kind === 'reword' && not(['slightly_improve'])) found.push(`reword, but the strength is ${strength}`);
  if (kind === 'reword' && scope && scope.removed.length + scope.added.length > 0) found.push('reword, but it changes what the node covers');
  if (kind === 'more_general' && scope && scope.removed.length > 0) found.push('more_general, but it removes entries');
  return found;
}

/**
 * Where an edit's own fields disagree. Reported for the person reviewing; nothing is rejected.
 *
 * @returns one list per edit, in order; empty when the edit is consistent.
 */
export function reflectionMismatches(edits: CheckedReflectionEdit[], context: string): string[][] {
  const retired = new Set(edits.filter(e => e.change_kind === 'retire' && e.node_id).map(e => e.node_id));
  return edits.map((e, i) => {
    const found = editMismatches(e);
    if (e.change_kind === 'new_item') {
      for (const edge of e.proposed_edges ?? []) {
        if (edge.edge_type === 'ASSUMES' && retired.has(edge.target_node_id)) found.push(`new node assumes ${edge.target_node_id}, which this reflection retires`);
      }
    }
    if (found.length > 0) console.warn(`[reflection-change] ${context} edit ${i + 1} (${e.node_id || 'new node'}): ${found.join('; ')}`);
    return found;
  });
}

/** The earlier wordings and the record a node shows in the scoped prompt. `titleOf` names a debate when the caller can. */
export function reflectionNodeHistory(node: PovNode, now: Date, titleOf?: (debateId: string) => string | undefined): ReflectionNodeHistory {
  const earlier_wordings = (node.description_history ?? [])
    .filter(h => h.previous && h.previous !== h.value)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 2)
    .map(h => {
      const debate_title = h.debate_id ? titleOf?.(h.debate_id) : undefined;
      return { date: h.date.slice(0, 10), description: h.previous!, ...(debate_title ? { debate_title } : {}) };
    });
  const { used_unchallenged, challenged, weakened } = readTestingFigures(node, now).whole_life;
  const used = used_unchallenged + challenged + weakened;
  return {
    ...(earlier_wordings.length > 0 ? { earlier_wordings } : {}),
    ...(used > 0 ? { record: { used, challenged: challenged + weakened } } : {}),
  };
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

function readEntry<K extends 'defeated_by' | 'shown_by'>(value: unknown, claimField: K) {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const entry = typeof v.entry === 'string' ? v.entry.trim() : '';
  if (!entry) return undefined;
  const claim = v[claimField];
  return {
    entry,
    ...(typeof claim === 'string' && claim.trim() ? { [claimField]: claim.trim() } : {}),
  } as { entry: string } & Partial<Record<K, string>>;
}

function readEntries<K extends 'defeated_by' | 'shown_by'>(value: unknown, claimField: K, field: string, context: string) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    warnUnreadable(field, value, context);
    return undefined;
  }
  const read = value.map(v => readEntry(v, claimField));
  const unreadable = value.filter((_, i) => read[i] === undefined);
  if (unreadable.length > 0) warnUnreadable(`${field} entry`, unreadable, context);
  const kept = read.filter((e): e is NonNullable<typeof e> => e !== undefined);
  // An empty list says "no entry changes"; a list with nothing readable says nothing.
  return kept.length > 0 || value.length === 0 ? kept : undefined;
}

function readScopeChanges(value: unknown, context: string): ReflectionScopeChanges | undefined {
  if (value === undefined || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof value !== 'object' || Array.isArray(value) || (v.removed === undefined && v.added === undefined)) {
    warnUnreadable('scope_changes', value, context);
    return undefined;
  }
  const removed = readEntries(v.removed, 'defeated_by', 'scope_changes.removed', context);
  const added = readEntries(v.added, 'shown_by', 'scope_changes.added', context);
  // Half a list would read as "nothing removed" or "nothing added", so both or neither.
  return removed && added ? { removed, added } : undefined;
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
