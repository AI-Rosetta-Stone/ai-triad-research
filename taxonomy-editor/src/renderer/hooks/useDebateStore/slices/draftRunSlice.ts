// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3818: run, stop and continue the per-part debate of a Test my draft debate. The rounds are lib/debate/draftTest/runPart;
// this supplies the AI call, the taxonomy matching and the save.
//
// Where the text goes (t/3809, D-335): only the company the author kept, no fallback to another model, and taxonomy
// matching on this computer only. NOT REACHABLE by a user until t/3810 passes: nothing creates `draft_test` in the app
// and no screen calls these actions.

import type { StateCreator } from 'zustand';
import { api } from '@bridge';
import { ActionableError } from '@lib/debate/errors';
import { addDraftCall, type RecordCall } from '@lib/debate/draftTest/callLog';
import { draftCacheMarks } from '@lib/debate/draftTest/cacheMarks';
import { checkPart } from '@lib/debate/draftTest/check';
import { draftFirstLook } from '@lib/debate/draftTest/firstLook';
import { debateFurther } from '@lib/debate/draftTest/further';
import { assertDraftCompany, DRAFT_CHECK_TIMEOUT_MS, DRAFT_TEMPERATURE, draftCamps, draftCheckModel, draftGrounding, draftReadTokens, draftUsesTaxonomy } from '@lib/debate/draftTest/host';
import { runPart, type RunPartDeps } from '@lib/debate/draftTest/runPart';
import { summarizePart } from '@lib/debate/draftTest/summary';
import { groupProblems } from '@lib/debate/draftTest/join';
import { draftWording } from '@lib/debate/draftTest/callCount';
import { wordPart } from '@lib/debate/draftTest/wording';
import { hasAuthorWork } from '@lib/debate/draftTest/carryOver';
import { askReasons } from '@lib/debate/draftTest/why';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { generateId, nowISO } from '@lib/debate/helpers';
import { getModelCapabilities } from '@lib/ai-client/registry';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { backendForModelWithFallback, useTaxonomyStore } from '../../useTaxonomyStore';
import type { RunLease } from '../shared/debateRunLease';
import { debatedAsItIs, listShortfall, needsRun } from '../shared/draftList';
import { newAbortController } from '../shared/guards';
import { getModelRegistry } from '../shared/modelConfig';
import { seatSouls } from '../shared/seatSouls';
import { storeTopic } from '../shared/storeTopic';
import { getAllKnownNodeIds, getRelevantTaxonomyContext } from '../shared/taxonomyContext';
import type { DebateStore } from '../types';
import type { DebateSession, TranscriptEntry } from '@lib/debate/types';

export interface DraftRunSlice {
  /** Debates one part, or carries on a stopped one. Stop is `stopDebateRun()`; `isRunning('debate', id)` says it is running. */
  debateDraftPart: (partId: string) => Promise<void>;
  /** t/3808: one more round on a finished part, then its list is rebuilt. Offered when `canDebateFurther` says so. */
  debateDraftFurther: (partId: string) => Promise<void>;
  /** Debates, in agenda order, every part that is not done, has changed since its debate, or has no up-to-date list of
   *  problems yet. */
  debateDraftAgenda: () => Promise<void>;
  /** t/3962: asks each reader of a finished part why it holds its problems, where there is no answer or it was
   *  unreadable: both "Ask for its reasons" and "Try again". */
  askDraftReasons: (partId: string) => Promise<void>;
  /** Reads the whole draft once per debater and orders the agenda. Returns the debaters that gave no usable answer:
   *  they are absent from each part's `sort`, so don't show them as 'none'. */
  lookAtDraft: () => Promise<string[]>;
}

/** The first look's answers on the latest parts, and its order for the parts still on the agenda. A part whose text
 *  changed while the look ran keeps what it had: the answers are about the old words. */
function withFirstLook(latest: DraftTest, looked: DraftTest): DraftTest {
  const seen = new Map(looked.parts.map(p => [p.id, p]));
  const parts = latest.parts.map(p => {
    const read = seen.get(p.id);
    return read && read.text === p.text ? { ...p, sort: read.sort, sort_needs: read.sort_needs } : p;
  });
  const ordered = looked.agenda.filter(id => latest.agenda.includes(id));
  return { ...latest, parts, agenda: [...ordered, ...latest.agenda.filter(id => !ordered.includes(id))] };
}

/** The second reader's problems, keeping anything the author set on them while it read. */
function keepAuthorEdits(latest: DraftProblem[] | undefined, before: DraftProblem[], checked: DraftProblem[]): DraftProblem[] {
  return checked.map(problem => {
    const now = latest?.find(p => p.id === problem.id);
    const was = before.find(p => p.id === problem.id);
    if (!now || !was) return problem;
    const edited = Object.keys(now).filter(k => now[k as keyof DraftProblem] !== was[k as keyof DraftProblem]);
    return { ...problem, ...Object.fromEntries(edited.map(k => [k, now[k as keyof DraftProblem]])) };
  });
}

/** Whether `next` drops a problem of this part that the author has worked on in the list as it is now. */
function dropsAuthorWork(current: DraftTest, before: DraftTest, next: DraftTest, partId: string): boolean {
  const ids = (test: DraftTest) => new Set(test.parts.find(p => p.id === partId)?.problems?.map(p => p.id));
  const listedBefore = ids(before);
  const kept = ids(next);
  return !!current.parts.find(p => p.id === partId)?.problems?.some(p => listedBefore.has(p.id) && !kept.has(p.id) && hasAuthorWork(p));
}

/** The reply limit the engine asks for, kept within what the model can write. */
function withinModel(model: string, maxTokens: number | undefined): number | undefined {
  const most = getModelCapabilities(getModelRegistry(), model).maxOutputTokens;
  return maxTokens === undefined || most === undefined ? maxTokens : Math.min(maxTokens, most);
}

/** Output room for reading a whole part (t/3863): a default limit can cut the list or its second reading off. */
function readRoom(model: string): number | undefined {
  return draftReadTokens(getModelCapabilities(getModelRegistry(), model).maxOutputTokens);
}

/** What the run owns on a part. Everything else (the text, the mark, the sorting) is the author's and may change meanwhile. */
function withRunResult(latest: DraftPart, ran: DraftPart): DraftPart {
  return { ...ran, title: latest.title, text: latest.text, after: latest.after, fixed: latest.fixed, sort: latest.sort };
}

/** What one run keeps from its start: the debate it was started on, and the model every one of its calls uses. */
interface Run { debateId: string; lease: RunLease; signal: AbortSignal; useModel: string; end: () => void; unsavedCalls?: boolean }

/** A debate that has recorded nothing yet, for the calls of a run to be added to. A new one each time: a save writes
 *  into `overview`. */
const noDiagnostics = (): NonNullable<DebateSession['diagnostics']> => ({
  enabled: false,
  entries: {},
  overview: { total_ai_calls: 0, total_response_time_ms: 0, claims_accepted: 0, claims_rejected: 0, move_type_counts: {}, disagreement_type_counts: {} },
});

export const createDraftRunSlice: StateCreator<DebateStore, [], [], DraftRunSlice> = (set, get) => {
  const model = (): string => get().debateModel || useTaxonomyStore.getState().geminiModel;

  /** The run's debate is open and the run may write to it. Stop ends the run's lease, and what was cut off is still
   *  its to keep. */
  const mayKeep = ({ debateId, lease, signal }: Run): boolean => get().activeDebate?.id === debateId && (lease.isValid() || signal.aborted);

  /** Keeps each try of each call with the debate (t/3990). A new object each time, so the website's save sees it. */
  function recordCalls(run: Run, useModel: string): RecordCall {
    return call => {
      if (!mayKeep(run)) return;
      const latest = get().activeDebate!;
      set({ activeDebate: { ...latest, diagnostics: addDraftCall(latest.diagnostics ?? noDiagnostics(), { ...call, model: useModel }) } });
      run.unsavedCalls = true;
    };
  }

  /** One run of one part's AI call, grounding and save, for the debate that was open when it started. */
  function depsFor(run: Run, partId?: string): RunPartDeps {
    const { signal, useModel } = run;
    const debate = get().activeDebate!;
    const topic = storeTopic();
    const known = getAllKnownNodeIds();
    return {
      camps: draftCamps(topic, camp => seatSouls(debate, camp as Parameters<typeof seatSouls>[1]).soul)
        .filter(c => debate.active_povers.includes(c.id)),
      grounding: draftGrounding(topic, (camp, matchText) => getRelevantTaxonomyContext(camp, matchText, '', undefined, { localOnly: true, draftText: true })),
      matchAgainst: 'part',
      taxonomy: draftUsesTaxonomy(useModel, getModelRegistry()),
      knownTaxonomyId: id => known.has(id),
      newId: generateId,
      now: nowISO,
      signal,
      record: recordCalls(run, useModel),
      ask: async (prompt, camp, maxTokens) => {
        assertRunsDebateOpen(run);
        set({ debateGenerating: camp, debateGeneratingStartedAt: Date.now() });
        return askModel(run, useModel, prompt, 'draft-part', withinModel(useModel, maxTokens));
      },
      save: (test, added) => saveRun(run, partId, test, added),
    };
  }

  /** A run sends nothing more once its debate is no longer the open one: the text is that debate's, and the reply
   *  could not be saved. The run is ended, so the engine asks nobody else. */
  function assertRunsDebateOpen({ debateId, lease, end }: Run): void {
    if (get().activeDebate?.id === debateId && lease.isValid()) return;
    end();
    throw new ActionableError({
      goal: 'Debate a part of the draft',
      problem: 'This run\u2019s debate is no longer open.',
      location: 'slices/draftRunSlice.ts',
      nextSteps: ['Open the draft debate again and continue the part.'],
    });
  }

  /** One call of a run, with no fallback to another company. The run's model was checked against the author's choice
   *  when the run started (`underRun`); the second reader is checked by `checkPart`. */
  async function askModel(run: Run, useModel: string, prompt: string, purpose: string, maxTokens?: number, timeoutMs?: number): Promise<string> {
    assertRunsDebateOpen(run);
    const { signal } = run;
    const reply = await api.generateText(prompt, useModel, timeoutMs, DRAFT_TEMPERATURE, { signal, noFallback: true, purpose, maxTokens, cachePrefixEnds: draftCacheMarks(prompt) });
    return reply.text;
  }

  /** Saves what the run owns: the one part it is running. Every other part stays as the author has it now. */
  async function saveRun({ debateId, lease, signal }: Run, partId: string | undefined, test: DraftTest, added?: TranscriptEntry, before?: DraftTest): Promise<void> {
    const sameDebate = (): boolean => get().activeDebate?.id === debateId && lease.isValid();
    // Switched away: this run has nowhere to write. The next reply is not asked for.
    if (!sameDebate() && !(get().activeDebate?.id === debateId && signal.aborted)) return;
    const latest = get().activeDebate!;
    const result = test.parts.find(p => p.id === partId);
    const problems = before?.parts.find(p => p.id === partId)?.problems;
    const draft = latest.draft_test!;
    const merged: DraftTest = {
      ...draft,
      parts: draft.parts.map(p => {
        if (!result || p.id !== partId) return p;
        const next = withRunResult(p, result);
        return problems && next.problems ? { ...next, problems: keepAuthorEdits(p.problems, problems, next.problems) } : next;
      }),
    };
    set({ activeDebate: { ...latest, draft_test: merged, transcript: added ? [...latest.transcript, added] : latest.transcript, updated_at: nowISO() } });
    await get().saveDebate('debateDraftPart');
  }

  /** The open debate's test, while the run may still write to it. */
  const openTest = ({ debateId, lease }: Run): DraftTest | undefined =>
    (get().activeDebate?.id === debateId && lease.isValid() ? get().activeDebate!.draft_test : undefined);

  /** Each reader's reasons, asked of the debaters' model. `again`: not the call that follows the debate. Each reader's
   *  answers go onto the test as it is then, so what the author did during the call is kept. */
  async function askWhy(run: Run, partId: string, again: boolean): Promise<void> {
    const test = openTest(run);
    if (!test || run.signal.aborted) return;
    const { camps, grounding, taxonomy, matchAgainst, signal, record } = depsFor(run, partId);
    await askReasons(test, partId, get().activeDebate!.transcript, {
      camps, grounding, taxonomy, matchAgainst, signal, record, again,
      ask: async (prompt, camp) => {
        assertRunsDebateOpen(run);
        set({ debateGenerating: camp, debateGeneratingStartedAt: Date.now(), debateActivity: `Asking why, part ${partId}` });
        return askModel(run, run.useModel, prompt, 'draft-why', readRoom(run.useModel));
      },
      save: async change => {
        const now = openTest(run);
        if (!now) return change(test);
        const next = change(now);
        set({ activeDebate: { ...get().activeDebate!, draft_test: next, updated_at: nowISO() } });
        await get().saveDebate('debateDraftPart');
        return next;
      },
    });
  }

  /** Joins problems that say the same thing and marks where the part cannot work (t/4009), with the debaters' model. */
  async function joinList(run: Run, partId: string): Promise<void> {
    const before = openTest(run);
    if (!before || run.signal.aborted) return;
    const { signal, useModel } = run;
    await groupProblems(before, partId, {
      ask: (prompt, step) => askModel(run, useModel, prompt, `draft-${step}`, readRoom(useModel)),
      model: useModel,
      // The author can answer a problem while the call runs. Then the list stays as it is, and the next try joins it
      // with that problem as the one kept.
      save: async test => {
        const now = openTest(run);
        if (now && dropsAuthorWork(now, before, test, partId)) {
          console.warn(`[draftTest] WARN: ${partId} was worked on while its problems were being joined, so its list is left as it was`);
          return;
        }
        await saveRun(run, partId, test, undefined, before);
      },
      signal,
      record: recordCalls(run, useModel),
    });
  }

  /** Writes the list's suggested changes as exact wording (t/4030), with the debaters' model. */
  async function wordList(run: Run, partId: string): Promise<void> {
    const before = openTest(run);
    if (!draftWording.inApp || !before || run.signal.aborted) return;
    const { signal, useModel } = run;
    await wordPart(before, partId, get().activeDebate!.transcript, {
      ask: prompt => askModel(run, useModel, prompt, 'draft-wording', readRoom(useModel)),
      model: useModel,
      save: test => saveRun(run, partId, test, undefined, before),
      signal,
      record: recordCalls(run, useModel),
    });
  }

  /** After a part's debate ends: list its problems, have them read a second time, then ask each reader why. A step
   *  already done is skipped. */
  async function listProblems(run: Run, partId: string, again: boolean): Promise<void> {
    const { signal, useModel } = run;
    const open = () => openTest(run);
    const part = () => open()?.parts.find(p => p.id === partId);
    if (part()?.state !== 'done') return;
    set({ debateGenerating: null, debateActivity: `Listing the problems in part ${partId}` });
    if (!part()!.problems || part()!.list_stale) {
      // Given as `before`, so what the author puts on the old list while the new one is written is kept.
      const listed = open()!;
      await summarizePart(listed, partId, get().activeDebate!.transcript, {
        ask: prompt => askModel(run, useModel, prompt, 'draft-summary', readRoom(useModel)),
        save: test => saveRun(run, partId, test, undefined, listed),
        signal,
        record: recordCalls(run, useModel),
      });
    }
    const before = open();
    if (!before || signal.aborted || !part()?.problems) return;
    if (!part()!.checked_by) await checkList(run, partId, before);
    await joinList(run, partId);
    await wordList(run, partId);
    await askWhy(run, partId, again);
  }

  /** The second reader's pass over a part's list. */
  async function checkList(run: Run, partId: string, before: DraftTest): Promise<void> {
    const { signal, useModel } = run;
    const debater = { model: useModel, backend: backendForModelWithFallback(useModel) };
    const reader = draftCheckModel(debater, before.ai_companies?.check, getModelRegistry());
    if (!reader) return;
    await checkPart(before, partId, get().activeDebate!.transcript, {
      ...reader,
      ask: prompt => askModel(run, reader.model, prompt, 'draft-check', readRoom(reader.model), DRAFT_CHECK_TIMEOUT_MS),
      save: test => saveRun(run, partId, test, undefined, before),
      signal,
      record: recordCalls(run, reader.model),
    });
  }

  /** The open draft debate's turn to talk to the AI: one driver, Stop, the company check and the shown error. */
  async function underRun(caller: string, work: (run: Run) => Promise<void>): Promise<void> {
    const debate = get().activeDebate;
    if (!debate?.draft_test || get().communityReadOnly) return;
    const debateId = debate.id;
    await get().runUnderDebateLease(caller, async (lease) => {
      const controller = newAbortController();
      // Read once: switching the model during a run changes the next run, not this one.
      const useModel = model();
      const run: Run = { debateId, lease, signal: controller.signal, useModel, end: () => controller.abort() };
      try {
        // Before anything is selected or sent.
        assertDraftCompany(debate.draft_test!, backendForModelWithFallback(useModel));
        set({ debateError: null });
        await work(run);
      } catch (err) {
        // The message, not the text of the draft: the refusals and the matching errors name no draft words.
        getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'error', debate_id: debateId, message: `${caller} stopped`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        if (get().activeDebate?.id === debateId) set({ debateError: err instanceof ActionableError ? err.problem : (err as Error).message });
      } finally {
        // A failed try may be followed by no other save, and it is the one the author most needs to see.
        if (run.unsavedCalls && mayKeep(run)) await get().saveDebate(caller);
        if (get().activeDebate?.id === debateId) set({ debateGenerating: null, debateActivity: null, debateGeneratingStartedAt: null });
      }
    });
  }

  async function runParts(partIds: string[], caller: string): Promise<void> {
    if (partIds.length === 0) return;
    await underRun(caller, async (run) => {
      for (const partId of partIds) {
        const current = get().activeDebate;
        if (!run.lease.isValid() || current?.id !== run.debateId) break;
        const part = current.draft_test!.parts.find(p => p.id === partId);
        // A finished debate whose list or second reading is missing is not debated again.
        const debates = !part || !debatedAsItIs(part) || !listShortfall(part);
        // A finished part handed to the run is not debated by it, so asking for its reasons then is asking again.
        const finished = part?.state === 'done' && debatedAsItIs(part);
        if (debates) {
          set({ debateActivity: `Debating part ${partId}` });
          await runPart(current.draft_test!, partId, current.transcript, depsFor(run, partId));
        }
        await listProblems(run, partId, finished);
      }
    });
  }

  async function debateDraftFurther(partId: string): Promise<void> {
    await underRun('debateDraftFurther', async (run) => {
      const { draft_test: draft, transcript } = get().activeDebate!;
      set({ debateActivity: `Debating part ${partId}` });
      await debateFurther(draft!, partId, transcript, depsFor(run, partId));
      await listProblems(run, partId, false);
    });
  }

  async function lookAtDraft(): Promise<string[]> {
    let unanswered: string[] = [];
    await underRun('lookAtDraft', async (run) => {
      const { debateId, lease, signal } = run;
      set({ debateActivity: 'Reading the draft' });
      const look = await draftFirstLook(get().activeDebate!.draft_test!, depsFor(run));
      unanswered = look.unanswered;
      const latest = get().activeDebate;
      if (signal.aborted || !lease.isValid() || latest?.id !== debateId) return;
      set({ activeDebate: { ...latest, draft_test: withFirstLook(latest.draft_test!, look.test), updated_at: nowISO() } });
      await get().saveDebate('lookAtDraft');
    });
    return unanswered;
  }

  return {
    lookAtDraft,
    debateDraftFurther,
    debateDraftPart: (partId) => runParts([partId], 'debateDraftPart'),
    askDraftReasons: (partId) => underRun('askDraftReasons', run => askWhy(run, partId, true)),
    debateDraftAgenda: () => {
      const draft = get().activeDebate?.draft_test;
      const toRun = new Set(draft?.parts.filter(needsRun).map(p => p.id));
      return runParts((draft?.agenda ?? []).filter(id => toRun.has(id)), 'debateDraftAgenda');
    },
  };
};
