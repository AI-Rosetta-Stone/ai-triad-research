// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The two files of the past-edit review (t/3563; design: engineering/tech-lead/design/t3556-past-edit-review.md).
 *
 * - `<run id>.json`, the review file: only the command writes it.
 * - `<run id>.decisions.json`, the decisions file: only the app writes it, so a resumed run cannot overwrite a decision.
 *
 * Both sit in `<data root>/taxonomy/proposals/reflection-review/`. An example of each, with made-up ideas, is in `fixtures/`.
 * Renderer-safe: no Node imports.
 */

import { testingDescriptionHash } from '../testingFigures.js';
import type { RewordedPair, ScopeDirection } from '../editWeighing.js';
import type { PovNode, TextEditSource } from '../taxonomyTypes.js';

export const REFLECTION_REVIEW_FORMAT_VERSION = 1;
/** Under the data root. */
export const REFLECTION_REVIEW_DIR = 'taxonomy/proposals/reflection-review';

export const reviewFileName = (runId: string): string => `${runId}.json`;
export const decisionsFileName = (runId: string): string => `${runId}.decisions.json`;

/** What `current_hash` is made from. A different hash on disk means the idea changed after the proposal. */
export function reviewTextHash(label: string, description: string): string {
  return testingDescriptionHash(`${label}\n${description}`);
}

export interface ReviewText {
  label: string;
  description: string;
}

// ── The review file ───────────────────────────────────────────────────────

/** What the model says a rewrite did. Kept beside the measured `direction`, which is the one shown and used (t/3578#2). */
export const REVIEW_STEP_DID = ['more_specific', 'more_general', 'replaced', 'reworded'] as const;
export type ReviewStepDid = (typeof REVIEW_STEP_DID)[number];

/** One saved wording, oldest first. */
export interface ReviewStep extends ReviewText {
  /** 1-based, as the model saw it. 1 is the first wording, which has nothing to compare with. */
  wording: number;
  date: string;
  source: TextEditSource;
  debate_id: string | null;
  /** Null when the debate is not saved. */
  debate_title: string | null;
  /** The reason recorded at the time: the debater's own account. */
  reason: string | null;
  /** Measured by code against the wording before (t/3553). False = no "Encompasses" list to compare; then the next four are empty. */
  scope_checked: boolean;
  direction: ScopeDirection | null;
  lost: string[];
  added: string[];
  /** Old entries kept by similarity but worded differently, with the new entry each is closest to. Not lost. Shown as 'Reworded: old → new'. */
  reworded?: RewordedPair[];
  /** The model's own answer. Absent when it gave none of the four values, and in runs made before t/3580. */
  did?: ReviewStepDid;
  size: 0 | 1 | 2;
  /** The model's judgement of the recorded reason; null on the first wording. */
  reason_earns_it: 'yes' | 'no' | 'unclear' | null;
  problem: string | null;
}

export type ReviewProposal =
  | { kind: 'no_change' }
  | ({ kind: 'new_text' } & ReviewText);

export interface ReviewRestored {
  entry: string;
  /** The `wording` it came from. */
  from_wording: number;
}

/** A separate idea the model proposes. It gets an id at Accept, and an ASSUMES edge from it to the reviewed idea. */
export interface ReviewNewIdea extends ReviewText {
  from_wording: number | null;
}

export type ReviewCheckName =
  | 'three_line_form'
  | 'restored_entry_not_in_wording'
  | 'entry_in_no_earlier_wording'
  | 'new_idea_near_copy'
  | 'scope_not_checked';

/** Something code found wrong or could not check. Shown to the reviewer, never repaired. */
export interface ReviewCheckFinding {
  check: ReviewCheckName;
  /** `proposal`, or `new_ideas[<index>]`. */
  on: string;
  detail: string;
}

interface ReviewItemBase {
  node_id: string;
  pov: string;
  category: string;
  /** reviewTextHash of the label and description the proposal was made from. */
  current_hash: string;
}

export interface ReviewedItem extends ReviewItemBase {
  status: 'done';
  /**
   * One to three plain sentences, read first: what happened to the idea and why the proposal helps, or for no change why the current
   * text is fine. A reply without it is unreadable (t/3563#4).
   */
  summary: string;
  steps: ReviewStep[];
  proposal: ReviewProposal;
  answers: Array<{ problem: string; how_the_proposal_deals_with_it: string }>;
  restored: ReviewRestored[];
  added_new: Array<{ entry: string; why: string }>;
  new_ideas: ReviewNewIdea[];
  confidence: 'high' | 'medium' | 'low';
  could_not_tell: string | null;
  checks: ReviewCheckFinding[];
}

/** The reply could not be read, twice. */
export interface FailedReviewItem extends ReviewItemBase {
  status: 'failed';
  error: string;
}

export type ReviewItem = ReviewedItem | FailedReviewItem;

export interface ReviewRunFile {
  format_version: number;
  run_id: string;
  created_at: string;
  updated_at: string;
  model: string;
  prompt_version: string;
  /** testing-figures formula version the counts shown to the model came from. */
  formula_version: number;
  cost_cap_usd: number;
  calls: number;
  cost_usd: number;
  items: ReviewItem[];
}

// ── The decisions file ────────────────────────────────────────────────────

export type ReviewDecisionState = 'accepting' | 'accepted' | 'kept' | 'skipped' | 'undoing' | 'undone';

export type ReviewPlain = Pick<PovNode, 'plain_description' | 'plain_description_version' | 'plain_description_provenance'>;

export interface ReviewDecision {
  state: ReviewDecisionState;
  at: string;
  /** The text saved, or being saved. Present from `accepting` on. */
  final?: ReviewText;
  /** The idea's text before the Accept: what Undo puts back. */
  previous?: ReviewText;
  /** New ideas ticked by the reviewer, with the ids recorded before the camp file is written. */
  new_ideas?: Array<{ id: string; index: number } & ReviewText>;
  /** The ids in `new_ideas` that this Accept was writing (the others were there from an earlier one): only these prove it was saved. */
  adding?: string[];
  /** The plain description, its version and provenance before the Accept, as far as the idea had them: Undo restores all three. */
  previous_plain?: ReviewPlain;
  edited_by_person: boolean;
}

export interface ReviewDecisionsFile {
  format_version: number;
  run_id: string;
  /** By node id. An idea with no entry is undecided. */
  decisions: Record<string, ReviewDecision>;
}

/** `--redo` replaces a proposal only when there is no decision to lose. */
export function canRedo(decision: ReviewDecision | undefined): boolean {
  return decision === undefined || decision.state === 'skipped' || decision.state === 'undone';
}
