// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The status fields of an entity record (t/1776, TL ruling t/1775): the statuses, and the rules for the `rejected`
 * fields. One validator for every writer, with shared vectors (`__fixtures__/entity-status-cases.json`) that the
 * PowerShell writer's tests read too, so the two rule sets cannot drift.
 *
 * Rules:
 *   - status is one of ENTITY_STATUSES;
 *   - a `rejected` record carries a non-blank `rejected_reason` (at most REJECTED_REASON_MAX characters) and a real
 *     calendar day in `rejected_at` ('YYYY-MM-DD'), and no `merged_into` (a rejection is not a merge tombstone);
 *   - any other status carries neither `rejected_reason` nor `rejected_at` (not even null).
 * Pure: never throws, takes `unknown`.
 */

export const ENTITY_STATUSES = ['proposed', 'approved', 'deprecated', 'rejected'] as const;
export const REJECTED_REASON_MAX = 500;

export type EntityStatusIssueCode =
  | 'status_unknown'
  | 'rejected_reason_missing' | 'rejected_reason_too_long' | 'rejected_at_invalid' | 'rejected_has_merged_into'
  | 'rejected_fields_on_other_status';
export interface EntityStatusIssue { code: EntityStatusIssueCode; field: string; message: string }

const issue = (code: EntityStatusIssueCode, field: string, message: string): EntityStatusIssue => ({ code, field, message });

/** True for 'YYYY-MM-DD' that is a real calendar day (no 2026-02-30). */
export function isIsoDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function rejectedIssues(rec: Record<string, unknown>): EntityStatusIssue[] {
  const out: EntityStatusIssue[] = [];
  const reason = rec.rejected_reason;
  if (typeof reason !== 'string' || reason.trim() === '') out.push(issue('rejected_reason_missing', 'rejected_reason', 'A rejected entity needs a reason.'));
  else if (reason.length > REJECTED_REASON_MAX) out.push(issue('rejected_reason_too_long', 'rejected_reason', `The reason is longer than ${REJECTED_REASON_MAX} characters.`));
  if (!isIsoDay(rec.rejected_at)) out.push(issue('rejected_at_invalid', 'rejected_at', 'A rejected entity needs the day it was rejected, as YYYY-MM-DD.'));
  if (rec.merged_into !== undefined && rec.merged_into !== null && rec.merged_into !== '') out.push(issue('rejected_has_merged_into', 'merged_into', 'A rejected entity is not a merge tombstone: it must not have merged_into.'));
  return out;
}

/** Every problem with the status fields of one entity record; [] when they are valid. */
export function entityStatusIssues(entity: unknown): EntityStatusIssue[] {
  const rec = (typeof entity === 'object' && entity !== null && !Array.isArray(entity) ? entity : {}) as Record<string, unknown>;
  const status = rec.status;
  if (typeof status !== 'string' || !(ENTITY_STATUSES as readonly string[]).includes(status)) {
    return [issue('status_unknown', 'status', `The status must be one of ${ENTITY_STATUSES.join(', ')}.`)];
  }
  if (status === 'rejected') return rejectedIssues(rec);
  const out: EntityStatusIssue[] = [];
  for (const field of ['rejected_reason', 'rejected_at']) {
    if (rec[field] !== undefined) out.push(issue('rejected_fields_on_other_status', field, `${field} is only for a rejected entity (this one is ${status}).`));
  }
  return out;
}
