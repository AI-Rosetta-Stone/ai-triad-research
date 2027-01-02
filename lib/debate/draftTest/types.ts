// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The saved shape of a Test my draft debate (t/3790, agreed with DebateWorkspace in t/3790#2 to #4). Browser-safe: types only.

import type { BackendId } from '../../ai-client/types.js';

/** One viewpoint's first reading of a part, before any debate. It never skips a part or calls one safe (t/3770#6). */
export type DraftSortAnswer = 'objection' | 'condition' | 'none';

/** A debate-sourced fix points to the statements it came from; an AI-drafted one is marked and may point to none. */
export interface DraftFix {
  id: string;
  text: string;
  ai_drafted: boolean;
  /** t/4030: the words of the part this change was written for. Not always the problem's `quote`: a joined problem
   *  carries changes made for its members' words. Set with `revised`, `remove` or `no_wording`. */
  replaces?: string;
  /** `replaces` with this change made, for the author to put in its place. Absent: start from the quote. */
  revised?: string;
  /** The change takes `replaces` out and puts nothing in its place. */
  remove?: true;
  /** What the author still has to decide: each `blank` is in `revised` word for word. */
  blanks?: { blank: string; decide: string }[];
  /** Why no wording was given. */
  no_wording?: string;
  entry_ids: string[];
  cost?: { text: string; entry_ids: string[] };
  objection?: { by: string; text: string; entry_ids: string[] };
}

/** What the author did about a problem. `text` and `reply` are the author's own words and reach no prompt. */
export interface DraftAnswer {
  kind: 'changed' | 'kept' | 'not_a_problem';
  fix_id?: string;
  /** The sentence as the author edited or wrote it. Once added to the draft it is part of the part's text. */
  text?: string;
  reply?: string;
}

/** One reason a reader gave, and what it rests on: a taxonomy id, or a value or boundary line it copied. */
export interface DraftReason { text: string; idea?: string; line?: string }

/** Why a reader holds a problem, in its own words (t/3962). An absent field: it gave no such reason. */
export interface DraftWhy {
  belief?: DraftReason;
  desire?: DraftReason;
  intention?: DraftReason;
  takes_for_granted?: string;
  /** What any change has to achieve for the reader to drop the problem. */
  must_achieve?: string;
}

/** 'dropped': asked, the reader no longer holds the problem. 'unread': asked, no usable reply. */
export type DraftReaderWhy = DraftWhy | 'dropped' | 'unread';

/** What a reader answers about one listed problem, whether or not it raised it (t/3995). */
export type DraftStand = 'objection' | 'condition' | 'none';

export interface DraftProblem {
  id: string;
  /** Agenda and table line. */
  title: string;
  /** Word for word from the part. */
  quote: string;
  what: string;
  /** Camp ids. */
  raised_by: string[];
  /** The statements it came from. A problem with none is not saved. */
  entry_ids: string[];
  fixes: DraftFix[];
  /** Model's reading of who might raise it, editable. Absent until the label is measured. */
  who?: { text: string; edited?: true };
  /** Model's reading of its kind (Practical, Legal, Credibility), editable. Absent until the label is measured. */
  kind?: { text: string; edited?: true };
  open_question?: string;
  reply_draft?: { text: string; does_not_answer: string; entry_ids: string[] };
  /** Added by code from a drafting note, not raised by the summary: 'found in the wording' (t/3776#18). */
  from_wording?: true;
  /** t/4009: the other words quoted by problems joined into this one. `quote` stays its own. */
  also_quotes?: string[];
  /** t/4009: readers who only noted it in the wording of a joined note. They are not counted as raising it. */
  noted_by?: string[];
  /** t/4009: every problem that was joined into this one, this one included, as it was before. */
  joined_from?: DraftProblem[];
  /** t/4009: ids of problems in earlier parts that are the same point. Saved on the later one only. */
  same_point_as?: string[];
  /** t/4009: the part cannot be carried out as written. Absent never means that it can. */
  cannot_work?: true;
  /**
   * By camp id (t/3962): reasons, for readers in `raised_by` and for those who agreed when asked. A rebuilt list starts
   * without any. A reader not in `raised_by` that answered none has no entry here, only in `stand`.
   */
  why?: Record<string, DraftReaderWhy>;
  /**
   * By camp id (t/3995): the answer when asked. No entry and `why` 'unread' means the reply was lost, which is never
   * 'none'. Runs saved before t/3995 have no `stand`.
   */
  stand?: Record<string, DraftStand>;
  /** Camps whose entry in `why` came from asking again, not from the call that follows the debate (t/3962#17). */
  why_asked_again?: string[];
  answer?: DraftAnswer;
  /** The author's; the app never fills them, and they reach no prompt. */
  priority?: string;
  owner?: string;
}

export type DraftNoteKind = 'contradiction' | 'impossible' | 'nobody_named' | 'unclear';

export interface DraftNote {
  by: string;
  /** Word for word from the part. */
  quote: string;
  note: string;
  kind: DraftNoteKind;
  entry_ids: string[];
}

/** The model that checked the problems' wording against their statements (t/3777#5). */
export interface DraftCheckedBy {
  model: string;
  same_family: boolean;
  /** Items the check removed, by kind. */
  dropped?: Partial<Record<DraftCheckKind, number>>;
}

/** What a whole finished result held besides its problems, kept while the part is debated again (t/3962). */
export interface DraftResult {
  /** Each reader's last answer in the rounds that the list covers, by camp id. */
  positions: Record<string, DraftSortAnswer>;
  unlisted_opposition?: string[];
  checked_by?: DraftCheckedBy;
  entry_ids: string[];
}

/** `result` marks an entry that is a whole result; without it, problems a rebuilt list no longer holds. */
export interface DraftEarlier { text: string; problems: DraftProblem[]; result?: DraftResult }

export interface DraftPart {
  /** 'P1'. Stays the same when the text is edited. */
  id: string;
  title: string;
  /** An exact copy of the author's text. */
  text: string;
  /** What followed it, so the parts rejoin into the draft. */
  after: string;
  /** By camp id. Absent = not sorted yet. */
  sort?: Record<string, DraftSortAnswer>;
  /** What each viewpoint that objects or sets a condition would need, keyed like `sort`. AI wording. */
  sort_needs?: Record<string, string>;
  /** Drafting notes on the wording; none of them counts as opposition. */
  notes?: DraftNote[];
  /** The author marked it as fixed. The flag only, never the reason (t/3770#3). */
  fixed?: true;
  state: 'not_started' | 'running' | 'stopped' | 'done';
  /** Its transcript entries. */
  entry_ids: string[];
  /** The text as last debated; when it differs from `text`, the text changed since. */
  debated_text?: string;
  /** Whether it was last debated as a part that can't change; when it differs from `fixed`, the debate starts again. */
  debated_fixed?: boolean;
  /** The added round now running or stopped (t/3808). Absent for the ordinary rounds. */
  further_round?: number;
  /**
   * An added round has finished and `problems` does not yet include it: the host summarises and checks again, even
   * though a list exists. Cleared when a new list is saved.
   */
  list_stale?: true;
  checked_by?: DraftCheckedBy;
  /** t/4009: the model whose reply joined repeated problems, and the one that marked them. Absent: not done. */
  joined_by?: string;
  marked_by?: string;
  /** t/4030: the model that wrote the changes as wording. Absent: not done. */
  worded_by?: string;
  /** How often the part was debated again from the start (t/3962). Problem ids are only compared within one run. */
  run?: number;
  problems?: DraftProblem[];
  /**
   * Viewpoints whose latest answer still opposes the part but that no listed problem carries (t/3793): the summary left
   * them out, or the second reader rejected what carried them. A problem found in the wording does not carry one.
   * Camp ids; absent when there are none, or no list yet.
   */
  unlisted_opposition?: string[];
  /**
   * Problems from before the part was last started again, newest last, each with the text they were about (t/3807).
   * Read-only: they enter no prompt and count in no total. The author's answers stay on them. The last finished result
   * is the newest entry that has `result`.
   */
  earlier?: DraftEarlier[];
}

/** One change the author made to a section's text, oldest first. The author's work: reaches no prompt (t/3962#5). */
export interface DraftChange {
  id: string;
  part_id: string;
  /** The section's whole text, before and after. */
  before: string;
  after: string;
  /** Set when the change came from answering a listed problem. */
  problem_id?: string;
  /** That problem's answer before this change. Absent = it had none. */
  answer_before?: DraftAnswer;
  /** The part's `run` when the change was made: the answer is put back only if it is still the same. */
  run?: number;
  at: string;
}

export interface DraftTest {
  /**
   * The AI companies the author was shown and kept (t/3809). Without `check`, or without this field, only the company
   * that runs the debate is used: draft text goes to nothing that is not listed here.
   */
  ai_companies?: { run: BackendId; check?: BackendId };
  parts: DraftPart[];
  /** Highest part number used so far; set when the author groups or splits. */
  highest_part?: number;
  /** Part ids in the order to debate them. Starts with every part; only the author reorders or removes. */
  agenda: string[];
  /** Whether the first look's prompts held the debaters' taxonomy ideas (t/3834). Absent = no first look. */
  first_look_ideas?: boolean;
  /** Kinds of critic the debaters do not speak for (model's reading). */
  not_represented?: string[];
  /** The author's text changes, for undo. Absent on drafts saved before this: nothing to undo. */
  changes?: DraftChange[];
}

/** What the second reader judges, one claim each (t/3793#9). */
export type DraftCheckKind = 'problem' | 'fix' | 'cost' | 'objection';
