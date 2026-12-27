// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * A reflection edit as a list of changes that code applies to the current text (t/3555#29, #30). Text that no change names stays character for character.
 * A change that cannot be applied exactly is refused with the reason, never guessed. Trial only.
 *
 * Pure and renderer-safe.
 */

import type { ArgumentNetworkEdge, ArgumentNetworkNode, DebateSession } from './types.js';

export type ReflectionList = 'Encompasses' | 'Excludes';

export type ReflectionOperation =
  | { op: 'add_entry'; list: ReflectionList; text: string }
  | { op: 'remove_entry'; list: ReflectionList; entry: string; claim_id: string; how: string }
  | { op: 'add_condition'; text: string; claim_id: string }
  | { op: 'change_line_1'; new_line_1: string; claim_id: string }
  | { op: 'retire'; claim_id: string };

/** A claim that ends below this was defeated (stipulated, design 'Removal check'). */
export const DEFEATED_CLAIM_THRESHOLD = 0.5;

/** What the removal check reads from the debate. */
export interface RemovalEvidence {
  nodeId: string;
  claims: ReadonlyArray<Pick<ArgumentNetworkNode, 'id' | 'text' | 'taxonomy_refs' | 'computed_strength' | 'base_strength'>>;
  edges: ReadonlyArray<Pick<ArgumentNetworkEdge, 'type' | 'source' | 'target'>>;
  /** `commitments.<this debater>.conceded`: the text of the other side's claims this debater conceded. */
  concededTexts: ReadonlyArray<string>;
}

/** The evidence for one debater's edit of one node, read from a saved debate. */
export function removalEvidence(session: Pick<DebateSession, 'argument_network' | 'commitments'>, debater: string, nodeId: string): RemovalEvidence {
  return {
    nodeId,
    claims: session.argument_network?.nodes ?? [],
    edges: session.argument_network?.edges ?? [],
    concededTexts: (session.commitments as Record<string, { conceded?: string[] }> | undefined)?.[debater]?.conceded ?? [],
  };
}

const foldText = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Why a claim does not justify removing an entry, or null when it does. */
export function removalRefusal(claimId: string, evidence: RemovalEvidence): string | null {
  const claim = evidence.claims.find(c => c.id === claimId);
  if (!claim) return `claim ${claimId || '(none)'} is not in the debate`;
  if (!(claim.taxonomy_refs ?? []).includes(evidence.nodeId)) return `claim ${claimId} did not use this node`;
  const end = claim.computed_strength ?? claim.base_strength;
  if (end !== undefined && end < DEFEATED_CLAIM_THRESHOLD) return null;
  const conceded = new Set(evidence.concededTexts.map(foldText));
  const concededIds = new Set(evidence.claims.filter(c => conceded.has(foldText(c.text))).map(c => c.id));
  if (evidence.edges.some(e => e.type === 'attacks' && e.target === claimId && concededIds.has(e.source))) return null;
  return `claim ${claimId} was neither defeated nor conceded`;
}

// ── Reading the reply ───────────────────────────────────────────────────────

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function readList(v: unknown): ReflectionList | null {
  const s = str(v).toLowerCase();
  return s === 'encompasses' ? 'Encompasses' : s === 'excludes' ? 'Excludes' : null;
}

/** The text fields each operation must carry besides `op` (and `list`, where it has one). */
const OPERATION_FIELDS: Record<ReflectionOperation['op'], { list?: true; fields: string[] }> = {
  add_entry: { list: true, fields: ['text'] },
  remove_entry: { list: true, fields: ['entry', 'claim_id', 'how'] },
  add_condition: { fields: ['text', 'claim_id'] },
  change_line_1: { fields: ['new_line_1', 'claim_id'] },
  retire: { fields: ['claim_id'] },
};

/** An operation with every field present, or null: a missing field makes it unreadable (t/3555#30). */
function readOperation(raw: unknown): ReflectionOperation | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const op = str(r.op);
  if (!Object.hasOwn(OPERATION_FIELDS, op)) return null;
  const shape = OPERATION_FIELDS[op as ReflectionOperation['op']];
  const read: Record<string, string> = { op };
  if (shape.list) {
    const list = readList(r.list);
    if (!list) return null;
    read.list = list;
  }
  for (const field of shape.fields) {
    const value = str(r[field]);
    if (!value) return null;
    read[field] = value;
  }
  return read as unknown as ReflectionOperation;
}

/** The operations of one edit. `unreadable` holds what could not be read, so a caller can count it. */
export function readReflectionOperations(raw: unknown): { operations: ReflectionOperation[]; unreadable: unknown[] } {
  if (!Array.isArray(raw)) return { operations: [], unreadable: raw === undefined ? [] : [raw] };
  const operations: ReflectionOperation[] = [];
  const unreadable: unknown[] = [];
  for (const item of raw) {
    const op = readOperation(item);
    if (op) operations.push(op);
    else unreadable.push(item);
  }
  return { operations, unreadable };
}

// ── Applying ────────────────────────────────────────────────────────────────

/** Where one entry of a list sits in the description: `start` to `end` is the entry without separators or a leading 'and'. */
interface Span { start: number; end: number; text: string }

/** The part of the description after a list's label, up to the next list or line. */
function listRange(description: string, list: ReflectionList): { start: number; end: number } | null {
  const label = new RegExp(`${list}:`, 'i').exec(description);
  if (!label) return null;
  const start = label.index + label[0].length;
  const rest = description.slice(start);
  const next = /\r?\n|Encompasses:|Excludes:/i.exec(rest);
  return { start, end: start + (next ? next.index : rest.length) };
}

/** Entries split at commas and semicolons outside brackets. */
function listEntries(description: string, range: { start: number; end: number }): Span[] {
  const spans: Span[] = [];
  let depth = 0;
  let from = range.start;
  const push = (to: number) => {
    const raw = description.slice(from, to);
    const lead = /^\s*(?:and\s+)?/i.exec(raw)![0].length;
    const text = raw.slice(lead).replace(/[\s.]+$/, '');
    if (text) spans.push({ start: from + lead, end: from + lead + text.length, text });
  };
  for (let i = range.start; i < range.end; i++) {
    const ch = description[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && (ch === ',' || ch === ';')) { push(i); from = i + 1; }
  }
  push(range.end);
  return spans;
}

const bareEntry = (s: string): string => s.trim().replace(/\.+$/, '');

export type RefusalCause = 'removal_check' | 'cannot_apply';

type Applied = { description: string } | { refused: string; cause?: RefusalCause };

function addEntry(description: string, list: ReflectionList, text: string): Applied {
  const entry = bareEntry(text);
  const range = listRange(description, list);
  if (!range) return { description: `${description.trimEnd()}\n${list}: ${entry}.` };
  const entries = listEntries(description, range);
  if (entries.some(e => e.text === entry)) return { refused: `${list} already has "${entry}"` };
  const last = entries.at(-1);
  if (!last) return { refused: `${list} has no entries to add to` };
  return { description: `${description.slice(0, last.end)}, ${entry}${description.slice(last.end)}` };
}

/** The entry that reads exactly `text`, with or without the period that closes it in the node. */
function findEntry(description: string, entries: Span[], text: string): number {
  return entries.findIndex(e => e.text === text || (description[e.end] === '.' && `${e.text}.` === text));
}

function removeEntry(description: string, list: ReflectionList, text: string): Applied {
  const range = listRange(description, list);
  const entries = range ? listEntries(description, range) : [];
  const at = findEntry(description, entries, text);
  if (at < 0) return { refused: `${list} has no entry that reads exactly "${text}"` };
  if (entries.length === 1) return { refused: `"${entries[0].text}" is the only ${list} entry` };
  // Cut the entry with the separator before it, or, for the first entry, the one after it.
  const [from, to] = at > 0 ? [entries[at - 1].end, entries[at].end] : [entries[0].start, entries[1].start];
  return { description: description.slice(0, from) + description.slice(to) };
}

/** Line 1 is everything before the first list. */
function splitLine1(description: string): { line1: string; rest: string } {
  const at = /\s*(?:Encompasses:|Excludes:)/i.exec(description);
  const cut = at ? at.index : description.length;
  return { line1: description.slice(0, cut), rest: description.slice(cut) };
}

function addCondition(description: string, text: string): Applied {
  const { line1, rest } = splitLine1(description);
  const condition = bareEntry(text).replace(/^[,\s]+/, '');
  if (line1.includes(condition)) return { refused: 'line 1 already has this condition' };
  return { description: `${line1.replace(/[\s.]+$/, '')}, ${condition}.${rest}` };
}

function changeLine1(description: string, text: string): Applied {
  const { line1, rest } = splitLine1(description);
  const next = text.trim();
  if (/Encompasses:|Excludes:|\n/i.test(next)) return { refused: 'the new first line holds more than a first line' };
  return next === line1 ? { refused: 'the new first line is the old one' } : { description: next + rest };
}

function applyOne(description: string, op: ReflectionOperation, evidence: RemovalEvidence): Applied {
  switch (op.op) {
    case 'add_entry': return addEntry(description, op.list, op.text);
    case 'remove_entry': {
      // Matched first: an entry that is not there counts against the reply, whatever its claim did.
      const removed = removeEntry(description, op.list, op.entry);
      if ('refused' in removed) return removed;
      const refused = removalRefusal(op.claim_id, evidence);
      return refused ? { refused, cause: 'removal_check' } : removed;
    }
    case 'add_condition': return addCondition(description, op.text);
    case 'change_line_1': return changeLine1(description, op.new_line_1);
    // Retiring changes no text: a person decides it.
    case 'retire': return { description };
  }
}

export interface AppliedReflectionEdit {
  /** The current text with the accepted operations applied; equal to the input when none was. */
  description: string;
  applied: ReflectionOperation[];
  /** `cannot_apply` counts as an unreadable reply in the trial; `removal_check` does not (t/3555#30). */
  refused: { operation: ReflectionOperation; reason: string; cause: RefusalCause }[];
  /** The edit asks for the node to be retired. Its text is unchanged; a person decides. */
  retire: boolean;
  /** `change_line_1` under `line1: 'note'`: the debater's concern, for a person to act on by hand. */
  notes: string[];
  /** True unless every applied operation only adds an entry: such an edit is never in Approve All (t/3555#29). */
  needs_reviewer: boolean;
}

/**
 * Apply one edit's operations to a node's current description.
 *
 * @param line1 `review`: a new first line is applied and needs a person (P1). `note`: a reflection
 * cannot change line 1, and the proposal is returned as a note (P2).
 */
export function applyReflectionOperations(
  description: string,
  operations: ReadonlyArray<ReflectionOperation>,
  evidence: RemovalEvidence,
  line1: 'review' | 'note' = 'review',
): AppliedReflectionEdit {
  const result: AppliedReflectionEdit = { description, applied: [], refused: [], retire: false, notes: [], needs_reviewer: false };
  for (const operation of operations) {
    if (operation.op === 'change_line_1' && line1 === 'note') {
      result.notes.push(operation.new_line_1);
      continue;
    }
    const outcome = applyOne(result.description, operation, evidence);
    if ('refused' in outcome) {
      result.refused.push({ operation, reason: outcome.refused, cause: outcome.cause ?? 'cannot_apply' });
      continue;
    }
    result.description = outcome.description;
    result.applied.push(operation);
    if (operation.op === 'retire') result.retire = true;
    if (operation.op !== 'add_entry') result.needs_reviewer = true;
  }
  return result;
}
