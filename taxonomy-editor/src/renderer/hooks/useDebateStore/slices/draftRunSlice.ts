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
import { draftFirstLook } from '@lib/debate/draftTest/firstLook';
import { assertDraftCompany, draftCamps, draftGrounding } from '@lib/debate/draftTest/host';
import { runPart, type RunPartDeps } from '@lib/debate/draftTest/runPart';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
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

export interface DraftRunSlice {
  /** Debates one part, or carries on a stopped one. Stop is `stopDebateRun()`; `isRunning('debate', id)` says it is running. */
  debateDraftPart: (partId: string) => Promise<void>;
  /** Debates, in agenda order, every part that is not done. */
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
    const sameDebate = (): boolean => get().activeDebate?.id === debateId && lease.isValid();
    return {
      camps: draftCamps(topic, camp => seatSouls(debate, camp as Parameters<typeof seatSouls>[1]).soul)
        .filter(c => debate.active_povers.includes(c.id)),
      grounding: draftGrounding(topic, (camp, matchText) => getRelevantTaxonomyContext(camp, matchText, '', undefined, { localOnly: true })),
      matchAgainst: 'part',
      knownTaxonomyId: id => known.has(id),
      newId: generateId,
      now: nowISO,
      signal,
      ask: async (prompt, camp, maxTokens) => {
        assertDraftCompany(get().activeDebate!.draft_test!, backendForModelWithFallback(model()));
        set({ debateGenerating: camp, debateGeneratingStartedAt: Date.now() });
        const reply = await api.generateText(prompt, model(), undefined, get().debateTemperature ?? undefined, { signal, noFallback: true, purpose: 'draft-part', maxTokens: withinModel(model(), maxTokens) });
        return reply.text;
      },
      save: async (test, added) => {
        // Switched away: this run has nowhere to write. The next reply is not asked for.
        if (!sameDebate() && !(get().activeDebate?.id === debateId && signal.aborted)) return;
        const latest = get().activeDebate!;
        const ran = new Map(test.parts.map(p => [p.id, p]));
        const draft = latest.draft_test!;
        const merged: DraftTest = { ...draft, parts: draft.parts.map(p => (ran.get(p.id)?.state === p.state && p.state === 'not_started' ? p : withRunResult(p, ran.get(p.id) ?? p))) };
        set({ activeDebate: { ...latest, draft_test: merged, transcript: added ? [...latest.transcript, added] : latest.transcript, updated_at: nowISO() } });
        await get().saveDebate('debateDraftPart');
      },
    };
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
      const done = new Set(draft?.parts.filter(p => p.state === 'done').map(p => p.id));
      return runParts((draft?.agenda ?? []).filter(id => !done.has(id)), 'debateDraftAgenda');
    },
  };
};
