// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Test my draft (t/3796, t/3797, t/3798): the author's edits to a draft debate's saved parts, agenda and problems.
// Nothing here calls a model. What the author types on a problem reaches no prompt (lib/debate/draftTest/authorWords.ts)
// and is not logged.

import type { StateCreator } from 'zustand';
import { mergeWithNext, splitPartAt } from '@lib/debate/draftTest/parts';
import { restoresAnswer } from '@lib/debate/draftTest/changes';
import type { DraftAnswer, DraftChange, DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { generateId, nowISO } from '@lib/debate/helpers';
import type { DebateStore } from '../types';

export type DraftProblemFields = Partial<Pick<DraftProblem, 'who' | 'kind' | 'priority' | 'owner'>>;

/** `blockedBy`: the later change to the same section that has to be undone first. Without it, the section or the change
 *  is gone, or its text is no longer what that change left. */
export type DraftUndoResult = { undone: true } | { undone: false; blockedBy?: DraftChange };

export interface DraftSlice {
  /** t/3963: changes a section's whole text without a listed problem. Section borders stay put. False = refused (empty). */
  editDraftText: (partId: string, text: string) => boolean;
  /** t/3963: undoes a text change. Only a section's newest change can go (t/3962#5). */
  undoDraftChange: (changeId: string) => DraftUndoResult;
  /** Saves (or with `undefined` removes) what the author did about a problem. A `changed` answer puts `answer.text` in
   *  the part's text in place of the quoted sentence; removing or replacing it puts the quote back. False = nothing was
   *  saved, because that sentence is no longer in the part's text (or appears more than once, so which one is unknown). */
  setDraftAnswer: (partId: string, problemId: string, answer: DraftAnswer | undefined) => boolean;
  /** t/3996: saves a section's whole text, as the author rewrote it, as the answer to one problem. The answer is
   *  `changed` with no sentence of its own, so there is nothing to swap back: Undo restores the text and the earlier
   *  answer. False = nothing was saved (no such problem, blank text, or the text as it already is). */
  answerDraftWithPassage: (partId: string, problemId: string, passageText: string) => boolean;
  /** The whole new order. A part left out is taken off; an unknown or repeated id is dropped. */
  setDraftAgenda: (partIds: string[]) => void;
  /** Merges the given keys into the problem; a key given as `undefined` is cleared. */
  setDraftProblemFields: (partId: string, problemId: string, fields: DraftProblemFields) => void;
  /** t/3815: groups a part with the one after it. False = refused (no next part, one already debated) and nothing changed. */
  mergeDraftPart: (partId: string) => boolean;
  /** t/3815: splits a part at a character offset in its text. False = refused (debated, or a half would be empty). */
  splitDraftPart: (partId: string, offset: number) => boolean;
  /** t/3815: marks a part as fixed, or unmarks it. The flag only, never the reason (t/3770#3). */
  setDraftPartFixed: (partId: string, fixed: boolean) => void;
}

/** `text` with its one occurrence of `find` replaced, or null when there is none or more than one. */
function replaceOnly(text: string, find: string, put: string): string | null {
  const at = text.indexOf(find);
  if (at < 0 || text.indexOf(find, at + 1) >= 0) return null;
  return text.slice(0, at) + put + text.slice(at + find.length);
}

/** The part's text after this answer replaces the earlier one, or null when a sentence to swap cannot be found. */
function answeredText(part: DraftPart, problem: DraftProblem, answer: DraftAnswer | undefined): string | null {
  const earlier = problem.answer;
  const restored = earlier?.kind === 'changed' && earlier.text ? replaceOnly(part.text, earlier.text, problem.quote) : part.text;
  if (restored === null || answer?.kind !== 'changed') return restored;
  return answer.text?.trim() ? replaceOnly(restored, problem.quote, answer.text) : null;
}

function withPart(draft: DraftTest, part: DraftPart): DraftTest {
  return { ...draft, parts: draft.parts.map(p => (p.id === part.id ? part : p)) };
}

function withAnswer(problem: DraftProblem, answer: DraftAnswer | undefined): DraftProblem {
  const { answer: _was, ...rest } = problem;
  return answer ? { ...rest, answer } : rest;
}

const newestChange = (draft: DraftTest, partId: string): DraftChange | undefined =>
  [...(draft.changes ?? [])].reverse().find(c => c.part_id === partId);

/** The record after a section's text went from `before.text` to `after`. A change that exactly takes back the newest
 *  one removes it instead of adding a second. */
function recorded(draft: DraftTest, before: DraftPart, after: string, problem?: DraftProblem): DraftChange[] {
  const changes = draft.changes ?? [];
  const newest = newestChange(draft, before.id);
  if (newest && newest.after === before.text && newest.before === after && newest.problem_id === problem?.id) {
    return changes.filter(c => c !== newest);
  }
  return [...changes, {
    id: generateId(), part_id: before.id, before: before.text, after,
    ...(problem ? { problem_id: problem.id, ...(problem.answer ? { answer_before: problem.answer } : {}) } : {}),
    ...(before.run ? { run: before.run } : {}),
    at: nowISO(),
  }];
}

/** The draft with one of its changes taken back. The earlier answer returns only to the problem it was given on. */
function withoutChange(draft: DraftTest, part: DraftPart, change: DraftChange): DraftTest {
  const problems = restoresAnswer(part, change)
    ? part.problems!.map(p => (p.id === change.problem_id ? withAnswer(p, change.answer_before) : p))
    : part.problems;
  const back: DraftPart = { ...part, text: change.before, ...(problems ? { problems } : {}) };
  return { ...withPart(draft, back), changes: draft.changes!.filter(c => c.id !== change.id) };
}

export const createDraftSlice: StateCreator<DebateStore, [], [], DraftSlice> = (set, get) => {
  /** The open debate's draft, unless this is someone else's read-only copy. */
  const openDraft = (): DraftTest | undefined => (get().communityReadOnly ? undefined : get().activeDebate?.draft_test);
  const find = (partId: string, problemId: string) => {
    const draft = openDraft();
    const part = draft?.parts.find(p => p.id === partId);
    const problem = part?.problems?.find(p => p.id === problemId);
    return draft && part && problem ? { draft, part, problem } : undefined;
  };
  const save = (draft: DraftTest, caller: string): void => {
    const debate = get().activeDebate;
    if (!debate) return;
    set({ activeDebate: { ...debate, draft_test: draft, updated_at: nowISO() } });
    void get().saveDebate(caller);
  };
  const refuse = (action: string, partId: string, problemId: string): false => {
    getGlobalRecorder()?.record({ type: 'state.change', component: 'debate-store', level: 'warn', debate_id: get().activeDebate?.id, message: `WARN: ${action} saved nothing (part ${partId}, problem ${problemId})` });
    return false;
  };

  /** Groups or splits; the library throws on what it refuses, which is a `false` here. The reshaped sections' undo
   *  records go: their text stays, but it is no longer that section's. */
  const reshape = (action: string, partId: string, change: (draft: DraftTest) => DraftTest): boolean => {
    const draft = openDraft();
    if (!draft) return false;
    try {
      const next = change(draft);
      const kept = new Map(next.parts.map(p => [p.id, p.text]));
      const same = new Set(draft.parts.filter(p => kept.get(p.id) === p.text).map(p => p.id));
      save(next.changes ? { ...next, changes: next.changes.filter(c => same.has(c.part_id)) } : next, action);
      return true;
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: get().activeDebate?.id, message: `WARN: ${action} refused for part ${partId}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      return false;
    }
  };

  return {
    mergeDraftPart: (partId) => reshape('mergeDraftPart', partId, draft => mergeWithNext(draft, partId)),
    splitDraftPart: (partId, offset) => reshape('splitDraftPart', partId, draft => splitPartAt(draft, partId, offset)),
    setDraftPartFixed: (partId, fixed) => {
      const draft = openDraft();
      const found = draft?.parts.find(p => p.id === partId);
      if (!draft || !found) return;
      const { fixed: _was, ...rest } = found;
      save(withPart(draft, fixed ? { ...rest, fixed: true } : rest), 'setDraftPartFixed');
    },

    editDraftText: (partId, text) => {
      const draft = openDraft();
      const found = draft?.parts.find(p => p.id === partId);
      if (!draft || !found || !text.trim()) {
        getGlobalRecorder()?.record({ type: 'state.change', component: 'debate-store', level: 'warn', debate_id: get().activeDebate?.id, message: `WARN: editDraftText saved nothing (part ${partId})` });
        return false;
      }
      if (text !== found.text) save({ ...withPart(draft, { ...found, text }), changes: recorded(draft, found, text) }, 'editDraftText');
      return true;
    },

    undoDraftChange: (changeId) => {
      const draft = openDraft();
      const change = draft?.changes?.find(c => c.id === changeId);
      const part = draft?.parts.find(p => p.id === change?.part_id);
      if (!draft || !change || !part) return { undone: false };
      const newest = newestChange(draft, part.id)!;
      if (newest.id !== change.id) return { undone: false, blockedBy: newest };
      if (part.text !== change.after) return { undone: false };
      save(withoutChange(draft, part, change), 'undoDraftChange');
      return { undone: true };
    },

    setDraftAnswer: (partId, problemId, answer) => {
      const found = find(partId, problemId);
      const text = found && answeredText(found.part, found.problem, answer);
      if (!found || text === null || text === undefined) return refuse('setDraftAnswer', partId, problemId);
      const problem = withAnswer(found.problem, answer);
      const part = { ...found.part, text, problems: found.part.problems!.map(p => (p.id === problemId ? problem : p)) };
      const next = withPart(found.draft, part);
      save(text === found.part.text ? next : { ...next, changes: recorded(found.draft, found.part, text, found.problem) }, 'setDraftAnswer');
      return true;
    },

    answerDraftWithPassage: (partId, problemId, passageText) => {
      const found = find(partId, problemId);
      if (!found || !passageText.trim() || passageText === found.part.text) return refuse('answerDraftWithPassage', partId, problemId);
      const { draft, part, problem } = found;
      // Typing the passage back to what it was is an undo: the record goes and the earlier answer returns.
      const newest = newestChange(draft, partId);
      if (newest && newest.problem_id === problemId && newest.after === part.text && newest.before === passageText && restoresAnswer(part, newest)) {
        save(withoutChange(draft, part, newest), 'answerDraftWithPassage');
        return true;
      }
      const answered = withAnswer(problem, { kind: 'changed' });
      const next = { ...part, text: passageText, problems: part.problems!.map(p => (p.id === problemId ? answered : p)) };
      save({ ...withPart(draft, next), changes: recorded(draft, part, passageText, problem) }, 'answerDraftWithPassage');
      return true;
    },

    setDraftAgenda: (partIds) => {
      const draft = openDraft();
      if (!draft) return;
      const known = new Set(draft.parts.map(p => p.id));
      save({ ...draft, agenda: [...new Set(partIds)].filter(id => known.has(id)) }, 'setDraftAgenda');
    },

    setDraftProblemFields: (partId, problemId, fields) => {
      const found = find(partId, problemId);
      if (!found) { refuse('setDraftProblemFields', partId, problemId); return; }
      const merged = Object.fromEntries(Object.entries({ ...found.problem, ...fields }).filter(([, v]) => v !== undefined)) as unknown as DraftProblem;
      const part = { ...found.part, problems: found.part.problems!.map(p => (p.id === problemId ? merged : p)) };
      save(withPart(found.draft, part), 'setDraftProblemFields');
    },
  };
};
