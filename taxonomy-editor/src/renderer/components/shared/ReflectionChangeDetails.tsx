// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What kind of change a reflection suggestion is, how strongly the debate supports it, what it
// adds to or removes from the node, and where its own fields disagree (t/3567).

import { useMemo } from 'react';
import { reflectionMismatches, type ReflectionChangeFields, type ReflectionChangeKind, type ReflectionStrength } from '@lib/debate/reflectionChange';
import type { ReflectionResult } from '../../hooks/useDebateStore';
import './ReflectionChangeDetails.css';

const CHANGE_LABELS: Record<ReflectionChangeKind, string> = {
  more_specific: 'Narrows the item',
  more_general: 'Widens the item',
  add_condition: 'Adds a condition',
  reword: 'Rewords only',
  new_item: 'New item',
  retire: 'Retires the item',
};

const STRENGTH_LABELS: Record<ReflectionStrength, string> = {
  slightly_improve: 'better wording',
  missed_something: 'it missed something',
  partly_wrong: 'partly wrong',
  wrong: 'wrong',
};

/** One list of reasons per edit, then one per new item; empty where the fields agree. */
export function useReflectionMismatches(result: ReflectionResult): string[][] {
  return useMemo(
    () => reflectionMismatches(
      [...result.edits.map(e => ({ ...e, node_id: e.node_id ?? undefined })), ...(result.new_item_proposals ?? [])],
      result.pover,
    ),
    [result],
  );
}

export function ReflectionChangeDetails({ change, scoped, mismatches }: {
  change: ReflectionChangeFields;
  /** The new instructions ask for these fields, so their absence is shown too. */
  scoped: boolean;
  mismatches?: string[];
}) {
  const { change_kind, strength, strength_reason, scope_changes } = change;
  if (!scoped && !change_kind && !strength) return null;
  const removed = scope_changes?.removed ?? [];
  const added = scope_changes?.added ?? [];
  return (
    <div className="rp-change">
      <div>
        <strong>{change_kind ? CHANGE_LABELS[change_kind] : 'Kind of change: not stated'}</strong>
        {' · '}
        Strength: {strength ? STRENGTH_LABELS[strength] : 'not stated'}
      </div>
      {strength_reason && <div className="rp-change-reason">{strength_reason}</div>}
      {(removed.length > 0 || added.length > 0) && (
        <ul className="rp-change-list">
          {removed.map((r, i) => (
            <li key={`r${i}`}>Removes: {r.entry}{r.defeated_by ? ` (defeated by ${r.defeated_by})` : ''}</li>
          ))}
          {added.map((a, i) => (
            <li key={`a${i}`}>Adds: {a.entry}{a.shown_by ? ` (shown by ${a.shown_by})` : ''}</li>
          ))}
        </ul>
      )}
      {mismatches && mismatches.length > 0 && (
        <div className="rp-change-mismatch" role="note">
          Check before approving: {mismatches.join('; ')}.
        </div>
      )}
    </div>
  );
}
