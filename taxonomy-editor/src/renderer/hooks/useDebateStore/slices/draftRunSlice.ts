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
import { checkPart } from '@lib/debate/draftTest/check';
import { draftFirstLook } from '@lib/debate/draftTest/firstLook';
import { assertDraftCompany, draftCamps, draftCheckModel, draftGrounding, draftUsesTaxonomy } from '@lib/debate/draftTest/host';
import { runPart, type RunPartDeps } from '@lib/debate/draftTest/runPart';
import { summarizePart } from '@lib/debate/draftTest/summary';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { generateId, nowISO } from '@lib/debate/helpers';
import { getModelCapabilities } from '@lib/ai-client/registry';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { backendForModelWithFallback, useTaxonomyStore } from '../../useTaxonomyStore';
import type { RunLease } from '../shared/debateRunLease';
import { newAbortController } from '../shared/guards';
import { getModelRegistry } from '../shared/modelConfig';
import { seatSouls } from '../shared/seatSouls';
import { storeTopic } from '../shared/storeTopic';
import { getAllKnownNodeIds, getRelevantTaxonomyContext } from '../shared/taxonomyContext';
import type { DebateStore } from '../types';
import type { TranscriptEntry } from '@lib/debate/types';

export interface DraftRunSlice {
  /** Debates one part, or carries on a stopped one. Stop is `stopDebateRun()`; `isRunning('debate', id)` says it is running. */
  debateDraftPart: (partId: string) => Promise<void>;
  /** Debates, in agenda order, every part that is not done or has no list of problems yet. */
  debateDraftAgenda: () => Promise<void>;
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

/** The reply limit the engine asks for, kept within what the model can write. */
function withinModel(model: string, maxTokens: number | undefined): number | undefined {
  const most = getModelCapabilities(getModelRegistry(), model).maxOutputTokens;
  return maxTokens === undefined || most === undefined ? maxTokens : Math.min(maxTokens, most);
}

/** What the run owns on a part. Everything else (the text, the mark, the sorting) is the author's and may change meanwhile. */
function withRunResult(latest: DraftPart, ran: DraftPart): DraftPart {
  return { ...ran, title: latest.title, text: latest.text, after: latest.after, fixed: latest.fixed, sort: latest.sort };
}

export const createDraftRunSlice: StateCreator<DebateStore, [], [], DraftRunSlice> = (set, get) => {
  const model = (): string => get().debateModel || useTaxonomyStore.getState().geminiModel;

  /** One run's AI call, grounding and save, for the debate that was open when it started. */
  function depsFor(debateId: string, lease: RunLease, signal: AbortSignal): RunPartDeps {
    const debate = get().activeDebate!;
    const topic = storeTopic();
    const known = getAllKnownNodeIds();
    return {
      camps: draftCamps(topic, camp => seatSouls(debate, camp as Parameters<typeof seatSouls>[1]).soul)
        .filter(c => debate.active_povers.includes(c.id)),
      grounding: draftGrounding(topic, (camp, matchText) => getRelevantTaxonomyContext(camp, matchText, '', undefined, { localOnly: true })),
      matchAgainst: 'part',
      taxonomy: draftUsesTaxonomy(model(), getModelRegistry()),
      knownTaxonomyId: id => known.has(id),
      newId: generateId,
      now: nowISO,
      signal,
      ask: async (prompt, camp, maxTokens) => {
        set({ debateGenerating: camp, debateGeneratingStartedAt: Date.now() });
        return askModel(model(), prompt, signal, 'draft-part', withinModel(model(), maxTokens));
      },
      save: (test, added) => saveRun(debateId, lease, signal, test, added),
    };
  }

  /** One call of a run: the company is checked first, and there is no fallback to another one. The second company the
   *  author kept serves the second reading only. */
  async function askModel(useModel: string, prompt: string, signal: AbortSignal, purpose: string, maxTokens?: number): Promise<string> {
    const draft = get().activeDebate!.draft_test!;
    const backend = backendForModelWithFallback(useModel);
    if (!(purpose === 'draft-check' && backend === draft.ai_companies?.check)) assertDraftCompany(draft, backend);
    const reply = await api.generateText(prompt, useModel, undefined, get().debateTemperature ?? undefined, { signal, noFallback: true, purpose, maxTokens });
    return reply.text;
  }

  async function saveRun(debateId: string, lease: RunLease, signal: AbortSignal, test: DraftTest, added?: TranscriptEntry, before?: DraftTest): Promise<void> {
    const sameDebate = (): boolean => get().activeDebate?.id === debateId && lease.isValid();
    // Switched away: this run has nowhere to write. The next reply is not asked for.
    if (!sameDebate() && !(get().activeDebate?.id === debateId && signal.aborted)) return;
    const latest = get().activeDebate!;
    const ran = new Map(test.parts.map(p => [p.id, p]));
    const read = new Map((before?.parts ?? []).map(p => [p.id, p]));
    const draft = latest.draft_test!;
    const merged: DraftTest = {
      ...draft,
      parts: draft.parts.map(p => {
        const result = ran.get(p.id);
        if (!result || (result.state === p.state && p.state === 'not_started')) return p;
        const problems = read.get(p.id)?.problems;
        const next = withRunResult(p, result);
        return problems && next.problems ? { ...next, problems: keepAuthorEdits(p.problems, problems, next.problems) } : next;
      }),
    };
    set({ activeDebate: { ...latest, draft_test: merged, transcript: added ? [...latest.transcript, added] : latest.transcript, updated_at: nowISO() } });
    await get().saveDebate('debateDraftPart');
  }

  /** After a part's debate ends: list its problems, then have them read a second time. A step already done is skipped. */
  async function listProblems(debateId: string, partId: string, lease: RunLease, signal: AbortSignal): Promise<void> {
    const open = (): DraftTest | undefined => (get().activeDebate?.id === debateId && lease.isValid() ? get().activeDebate!.draft_test : undefined);
    const part = () => open()?.parts.find(p => p.id === partId);
    if (part()?.state !== 'done') return;
    set({ debateGenerating: null, debateActivity: `Listing the problems in part ${partId}` });
    if (!part()!.problems) {
      await summarizePart(open()!, partId, get().activeDebate!.transcript, {
        ask: prompt => askModel(model(), prompt, signal, 'draft-summary'),
        save: test => saveRun(debateId, lease, signal, test),
        signal,
      });
    }
    const before = open();
    if (!before || signal.aborted || !part()?.problems || part()!.checked_by) return;
    const run = { model: model(), backend: backendForModelWithFallback(model()) };
    const reader = draftCheckModel(run, before.ai_companies?.check, getModelRegistry().debateTiers?.basic ?? {});
    await checkPart(before, partId, get().activeDebate!.transcript, {
      ...reader,
      ask: prompt => askModel(reader.model, prompt, signal, 'draft-check'),
      save: test => saveRun(debateId, lease, signal, test, undefined, before),
      signal,
    });
  }

  /** The open draft debate's turn to talk to the AI: one driver, Stop, the company check and the shown error. */
  async function underRun(caller: string, work: (debateId: string, lease: RunLease, signal: AbortSignal) => Promise<void>): Promise<void> {
    const debate = get().activeDebate;
    if (!debate?.draft_test || get().communityReadOnly) return;
    const debateId = debate.id;
    await get().runUnderDebateLease(caller, async (lease) => {
      const controller = newAbortController();
      try {
        // Before anything is selected or sent; `ask` checks again, since the model can be switched mid-run.
        assertDraftCompany(debate.draft_test!, backendForModelWithFallback(model()));
        set({ debateError: null });
        await work(debateId, lease, controller.signal);
      } catch (err) {
        // The message, not the text of the draft: the refusals and the matching errors name no draft words.
        getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'error', debate_id: debateId, message: `${caller} stopped`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        if (get().activeDebate?.id === debateId) set({ debateError: err instanceof ActionableError ? err.problem : (err as Error).message });
      } finally {
        if (get().activeDebate?.id === debateId) set({ debateGenerating: null, debateActivity: null, debateGeneratingStartedAt: null });
      }
    });
  }

  async function runParts(partIds: string[], caller: string): Promise<void> {
    if (partIds.length === 0) return;
    await underRun(caller, async (debateId, lease, signal) => {
      for (const partId of partIds) {
        const current = get().activeDebate;
        if (!lease.isValid() || current?.id !== debateId) break;
        set({ debateActivity: `Debating part ${partId}` });
        await runPart(current.draft_test!, partId, current.transcript, depsFor(debateId, lease, signal));
        await listProblems(debateId, partId, lease, signal);
      }
    });
  }

  async function lookAtDraft(): Promise<string[]> {
    let unanswered: string[] = [];
    await underRun('lookAtDraft', async (debateId, lease, signal) => {
      set({ debateActivity: 'Reading the draft' });
      const look = await draftFirstLook(get().activeDebate!.draft_test!, depsFor(debateId, lease, signal));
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
    debateDraftPart: (partId) => runParts([partId], 'debateDraftPart'),
    debateDraftAgenda: () => {
      const draft = get().activeDebate?.draft_test;
      const done = new Set(draft?.parts.filter(p => p.state === 'done' && p.problems).map(p => p.id));
      return runParts((draft?.agenda ?? []).filter(id => !done.has(id)), 'debateDraftAgenda');
    },
  };
};
