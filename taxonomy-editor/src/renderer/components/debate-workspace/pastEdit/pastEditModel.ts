// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: the rules of the past-edit review screen (docs/ux/past-edit-review.md; Tech Lead t/3565#3): which chip an idea wears, how a past step reads, what the
// code checks say about the text in the box, and which buttons are on. Pure: files, saving and the taxonomy are the caller's.

import { encompassesEntries } from '@lib/debate/editWeighing';
import { ActionableError } from '@lib/debate/errors';
import { reviewTextHash, type ReviewDecision, type ReviewItem, type ReviewStep, type ReviewText } from '@lib/debate/reflectionReview/types';

/** How an Accept that stopped partway was recovered, when it was not simply finished (the app's recovery says which). */
export type Recovery = 'nothing_saved' | 'matches_neither';

export interface IdeaState {
  item: ReviewItem;
  decision?: ReviewDecision;
  /** The idea as it is in the taxonomy now; null when it isn't there. */
  current: ReviewText | null;
  recovery?: Recovery;
  /** The idea that replaced this one. */
  supersededBy?: { id: string; label: string };
}

export type Chip = 'Fix proposed' | 'No change' | 'Changed since' | 'Interrupted' | 'Needs attention' | 'Accepted' | 'Kept' | 'Skipped' | 'Undone';

const DECIDED: Partial<Record<ReviewDecision['state'], Chip>> = { accepted: 'Accepted', kept: 'Kept', skipped: 'Skipped', undone: 'Undone' };

/** The idea no longer reads as it did when the proposal was made. */
export function changedSince({ item, current }: IdeaState): boolean {
  return !current || reviewTextHash(current.label, current.description) !== item.current_hash;
}

export function chipOf(state: IdeaState): Chip {
  if (state.recovery === 'matches_neither') return 'Needs attention';
  const decided = state.decision && DECIDED[state.decision.state];
  if (decided) return decided;
  if (state.recovery === 'nothing_saved') return 'Interrupted';
  if (state.item.status === 'failed' || state.supersededBy) return 'Needs attention';
  if (changedSince(state)) return 'Changed since';
  return state.item.proposal.kind === 'no_change' ? 'No change' : 'Fix proposed';
}

export const isDecided = (chip: Chip): boolean => chip === 'Accepted' || chip === 'Kept' || chip === 'Skipped' || chip === 'Undone';

export type Show = 'undecided' | 'all' | 'decided' | 'attention';
export type Order = 'as_run' | 'least_sure';

const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 } as const;
const sureness = (item: ReviewItem): number => (item.status === 'failed' ? -1 : CONFIDENCE_RANK[item.confidence]);
const needsAttention = (chip: Chip): boolean => chip === 'Needs attention' || chip === 'Interrupted' || chip === 'Changed since';

/** The list's rows. An undone idea is open again, so it counts as undecided. */
export function shownIdeas(ideas: readonly IdeaState[], show: Show, order: Order): IdeaState[] {
  const keep = (s: IdeaState): boolean => {
    const chip = chipOf(s);
    if (show === 'all') return true;
    if (show === 'attention') return needsAttention(chip);
    const decided = isDecided(chip) && chip !== 'Undone';
    return show === 'decided' ? decided : !decided;
  };
  const rows = ideas.filter(keep);
  return order === 'least_sure' ? [...rows].sort((a, b) => sureness(a.item) - sureness(b.item)) : rows;
}

/** Tech Lead t/3565#3: the kind of a past step comes from the measurement. */
export function stepKind(step: ReviewStep): string {
  if (step.wording === 1) return 'First wording';
  if (!step.scope_checked || !step.direction) return 'Scope not checked';
  return { replaced: 'Replaced part of the idea', more_specific: 'Made more specific', more_general: 'Made more general', unchanged: 'Reworded' }[step.direction];
}

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** The three lines: the idea, then "Encompasses:", then "Excludes:". */
export function hasThreeLineForm(description: string): boolean {
  const lines = description.split('\n').map(l => l.trim()).filter(Boolean);
  return lines.length === 3 && /^encompasses:\s*\S/i.test(lines[1]) && /^excludes:\s*\S/i.test(lines[2]);
}

export interface Restored { entry: string; fromDate: string }
export interface NewEntry { entry: string; reason: string | null }
export interface TextChecks {
  threeLines: boolean;
  scopeChecked: boolean;
  restored: Restored[];
  newEntries: NewEntry[];
}

/**
 * The checks on the text in the box, run again after each edit. An entry is matched on its words, so one a person rewords reads as
 * new: it is shown for them to judge, never refused. The command's own findings on the proposal are in `item.checks`.
 */
export function checkText(text: string, state: IdeaState): TextChecks {
  const { item, current } = state;
  const steps = item.status === 'done' ? item.steps : [];
  const now = new Set(encompassesEntries(current?.description ?? '').map(norm));
  const reasons = new Map((item.status === 'done' ? item.added_new : []).map(a => [norm(a.entry), a.why]));
  const restored: Restored[] = [];
  const newEntries: NewEntry[] = [];
  const entries = encompassesEntries(text);
  for (const entry of entries) {
    if (now.has(norm(entry))) continue;
    const from = steps.find(s => encompassesEntries(s.description).some(e => norm(e) === norm(entry)));
    if (from) restored.push({ entry, fromDate: from.date });
    else newEntries.push({ entry, reason: reasons.get(norm(entry)) ?? null });
  }
  return { threeLines: hasThreeLineForm(text), scopeChecked: entries.length > 0, restored, newEntries };
}

/** A write the main process turned down: nothing was saved. Any other failure may have stopped partway. */
export class ReviewRefusal extends ActionableError {
  constructor(...args: ConstructorParameters<typeof ActionableError>) {
    super(...args);
    Object.setPrototypeOf(this, ReviewRefusal.prototype); // the base class resets it to its own
  }
}

/** Why a card whose file holds neither text can't go on, naming the action that stopped. */
export function neitherReason({ decision }: IdeaState): string {
  return decision?.state === 'undoing'
    ? 'An Undo was interrupted, and the file now holds neither the accepted text nor the earlier one. Nothing was repaired.'
    : 'An Accept was interrupted, and the file now holds neither your text nor the old one. Nothing was repaired.';
}

/** Why Undo is off on an accepted card: it would overwrite a later edit. */
export function undoOffReason({ decision, current }: IdeaState): string | null {
  const accepted = decision?.final;
  if (current && accepted && current.label === accepted.label && current.description === accepted.description) return null;
  return 'This idea was edited after the Accept, so Undo is off: it would overwrite that edit.';
}

export interface AcceptGate {
  /** Why Accept is off, in the words shown beside it; null when it is on. */
  offReason: string | null;
  on: boolean;
}

export interface AcceptInputs {
  state: IdeaState;
  text: ReviewText;
  /** Something else in the app is unsaved. */
  otherUnsaved: boolean;
  /** The idea that replaced this one, if any. */
  supersededBy: string | null;
  /** A proposed new idea is ticked. */
  addsNewIdea: boolean;
}

/**
 * A proposed new idea as the card shows it: what the person has typed or ticked here, else, after an Accept that stopped before
 * saving, what they had ticked then (the decision keeps it), else the proposal, unticked.
 */
export function newIdeaEntry(state: IdeaState, index: number, typed: { ticked: boolean; text: ReviewText } | undefined): { ticked: boolean; text: ReviewText } {
  if (typed) return typed;
  const stopped = state.decision?.state === 'accepting' ? state.decision.new_ideas?.find(n => n.index === index) : undefined;
  const proposed = stopped ?? (state.item.status === 'done' ? state.item.new_ideas[index] : undefined);
  return { ticked: !!stopped, text: { label: proposed?.label ?? '', description: proposed?.description ?? '' } };
}

/** A new idea an earlier Accept added and that is still there: it is not offered again (the main process would ignore the tick). */
export function alreadyAdded({ decision }: IdeaState, index: number): boolean {
  const added = decision?.new_ideas?.find(n => n.index === index);
  if (!added) return false;
  return decision?.state === 'undone' || (decision?.state === 'accepting' && !!decision.adding && !decision.adding.includes(added.id));
}

export const textEdited = (text: ReviewText, current: ReviewText | null): boolean => !current || text.label !== current.label || text.description !== current.description;

function offReasonOf({ state, text, otherUnsaved, supersededBy }: AcceptInputs): string | null {
  if (supersededBy) return 'This idea has been replaced by another one.';
  if (state.recovery === 'matches_neither') return neitherReason(state);
  if (changedSince(state)) return 'This idea changed after the proposal was made. Accept is off.';
  if (otherUnsaved) return 'You have unsaved changes elsewhere. Save them first; Accept writes straight to the file.';
  // An unchanged idea is left as it is, whatever its form, so there is nothing to refuse (t/3643).
  if (textEdited(text, state.current) && !hasThreeLineForm(text.description)) return 'The text needs its three lines: the idea, Encompasses, Excludes.';
  return null;
}

/** With nothing to save (no edit, no new idea) Accept is off without a warning: the proposal was 'no change'. */
export function acceptGate(inputs: AcceptInputs): AcceptGate {
  const offReason = offReasonOf(inputs);
  return { offReason, on: offReason === null && (inputs.addsNewIdea || textEdited(inputs.text, inputs.state.current)) };
}

/**
 * How many proposed new ideas Accept would leave behind while changing the idea's text: a change often moves details into them, and
 * those are lost unless ticked (t/3643).
 */
export function newIdeasLeftOut(state: IdeaState, typed: Record<number, { ticked: boolean; text: ReviewText }>, text: ReviewText): number {
  const { item } = state;
  if (item.status !== 'done' || item.proposal.kind !== 'new_text' || !textEdited(text, state.current)) return 0;
  return item.new_ideas.filter((_, i) => !alreadyAdded(state, i) && !newIdeaEntry(state, i, typed[i]).ticked).length;
}

export function acceptLabel(edited: boolean, newIdeas: number): string {
  if (newIdeas === 0) return 'Accept';
  const ideas = `${newIdeas} new idea${newIdeas === 1 ? '' : 's'}`;
  return edited ? `Accept and add ${ideas}` : `Add ${ideas}`;
}

export interface DiffPart { text: string; changed: boolean }

/** Tech Lead t/3565#3: the words that differ, for each side (longest common subsequence of words). */
export function wordDiff(before: string, after: string): { before: DiffPart[]; after: DiffPart[] } {
  const a = before.split(/(\s+)/).filter(Boolean);
  const b = after.split(/(\s+)/).filter(Boolean);
  const len: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const left: DiffPart[] = [];
  const right: DiffPart[] = [];
  const push = (parts: DiffPart[], text: string, changed: boolean) => {
    const last = parts[parts.length - 1];
    // Space between two changed words belongs to the change, so a run is marked once.
    if (last && last.changed === changed) last.text += text;
    else parts.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { push(left, a[i++], false); push(right, b[j++], false); }
    else if (i < a.length && (j >= b.length || len[i + 1][j] >= len[i][j + 1])) push(left, a[i++], true);
    else push(right, b[j++], true);
  }
  return { before: left, after: right };
}
