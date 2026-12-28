// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: the screen's reader and writer: the run files come from the main process (t/3564), ids and counts from the loaded taxonomy.

import { api } from '@bridge';
import { errorMessage } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { readTestingFigures } from '@lib/debate/testingFigures';
import type { PovNode, TestingCounts } from '@lib/debate/taxonomyTypes';
import type { TopicContext } from '@lib/topic/browser';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import { allNodesById } from '../../../hooks/useTaxonomyStore/superseded';
import { missingPlainDescriptions, requestPlainDescriptions, usePlainDescriptionStore } from '../../../utils/plainDescriptionQueue';
import type { ReviewRead, ReviewRunSummary, ReviewWriteResult } from '../../../bridge/reflectionReviewTypes';
import { campLabelFor } from '../../analysis/engagementTree';
import { setDraft } from './pastEditDrafts';
import { ReviewRefusal } from './pastEditModel';
import type { PastEditActions, ScreenIdea, UsageCounts } from './types';

const usageOf = (counts: TestingCounts): UsageCounts => ({
  used: counts.used_unchallenged + counts.challenged + counts.weakened,
  challenged: counts.challenged + counts.weakened,
});

function fromTaxonomy(node: PovNode | undefined, nodes: Map<string, PovNode>): Pick<ScreenIdea, 'usage' | 'supersededBy'> {
  if (!node) return {};
  const figures = readTestingFigures(node, new Date());
  const replacement = node.superseded_by;
  return {
    usage: { wording: usageOf(figures.current_wording), life: usageOf(figures.whole_life) },
    ...(replacement ? { supersededBy: { id: replacement, label: nodes.get(replacement)?.label ?? replacement } } : {}),
  };
}

/** The run's ideas as the screen shows them, in the run's order. */
export function screenIdeas(read: ReviewRead, nodes: Map<string, PovNode>, topic: TopicContext): ScreenIdea[] {
  const missing = new Set(read.missingPlainDescription);
  return read.review.items.map(item => {
    const id = item.node_id;
    const recovery = read.recovery[id];
    return {
      item,
      decision: read.decisions.decisions[id],
      current: read.current[id] ?? null,
      campName: campLabelFor(topic, id.split('-', 1)[0]),
      ...(recovery === 'finished' ? { finishedByRecovery: true } : recovery ? { recovery } : {}),
      plainDescriptionMissing: missing.has(id),
      ...fromTaxonomy(nodes.get(id), nodes),
    };
  });
}

export const loadedNodes = (): Map<string, PovNode> => allNodesById(useTaxonomyStore.getState());

export interface OpenRun {
  runId: string;
  read: ReviewRead;
  /** The readable runs, newest first. */
  runs: ReviewRunSummary[];
  /** Run files that could not be read, with why. */
  unreadable: string[];
}

/** The run asked for, else the newest that can be read; null when there is none at all. */
export async function openRun(wanted: string | null = null): Promise<OpenRun | { runId: null; unreadable: string[] }> {
  const listed = await api.listReflectionReviews();
  const unreadable = listed.filter(r => r.error).map(r => `${r.runId}: ${r.error}`);
  const runs = listed.filter(r => !r.error).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const open = runs.find(r => r.runId === wanted) ?? runs[0];
  if (!open) return { runId: null, unreadable };
  return { runId: open.runId, read: await api.readReflectionReview(open.runId), runs, unreadable };
}

function refused(action: string, reason: string): ReviewRefusal {
  return new ReviewRefusal({ goal: `${action} a past reflection edit`, problem: reason, location: 'pastEdit/pastEditData.ts', nextSteps: ['Read the reason, then try again.'] });
}

/** Throws unless the write happened. `changed` is not an error for Accept: the re-read shows the card as changed. */
function checkWrite(action: string, result: ReviewWriteResult, changedIsError: boolean): boolean {
  if (result.status === 'done') return true;
  if (result.status === 'refused') throw refused(action, result.reason);
  if (changedIsError) throw refused(action, 'This idea changed since the screen read it, so nothing was saved.');
  return false;
}

interface Hooks {
  runId: string;
  /** Read the run again and redraw. Never rejects: the write has already happened. */
  reread: () => Promise<void>;
  /** The files were written but the app could not reload them. */
  onReloadFailed: (message: string) => void;
  openIdea: (nodeId: string) => void;
}

export function pastEditActions({ runId, reread, onReloadFailed, openIdea }: Hooks): PastEditActions {
  /** After a write to the taxonomy: take the files into the app, redraw, then write the plain descriptions they need. */
  const reload = async (writtenIds: string[]) => {
    const report = await useTaxonomyStore.getState().reloadKeepingEdits();
    if (!report.ok) onReloadFailed(report.message ?? 'The app could not reload the changed files.');
    await reread();
    // Only those without one: the queue would rewrite an existing text, and Undo has just restored the old one.
    const missing = new Set(report.ok ? missingPlainDescriptions(useTaxonomyStore.getState()) : []);
    const needed = writtenIds.filter(id => missing.has(id));
    if (needed.length > 0) void requestPlainDescriptions(() => useTaxonomyStore.getState(), needed).then(reread);
  };
  /** An Accept or Undo that failed may have stopped partway: read the run (which settles it), then take the files into the app. */
  const afterFailure = async <T,>(write: () => Promise<T>): Promise<T> => {
    try {
      return await write();
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'pastEditData', level: 'error', message: 'A past-edit write failed; reading the run again', error: { name: (err as Error).name, message: errorMessage(err), stack: (err as Error).stack } });
      try {
        await reread();
        await reload([]);
      } catch (reloadErr) {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'pastEditData', level: 'error', message: 'Reloading after a failed past-edit write failed', error: { name: (reloadErr as Error).name, message: errorMessage(reloadErr), stack: (reloadErr as Error).stack } });
        onReloadFailed(errorMessage(reloadErr));
      }
      throw err;
    }
  };
  const decide = async (nodeId: string, state: 'kept' | 'skipped') => {
    const result = await api.decideReflectionReview(runId, nodeId, state);
    if (result.status !== 'done') await reread();
    checkWrite(state === 'kept' ? 'Keep' : 'Skip', result, true);
    await reread();
  };
  return {
    accept: async ({ nodeId, text, newIdeas, editedByPerson }) => {
      const result = await afterFailure(() => api.acceptReflectionReview(runId, nodeId, { final: text, newIdeas, editedByPerson }));
      if (!checkWrite('Accept', result, false)) return reload([]);
      setDraft(runId, nodeId, null); // accepted: the decision holds the text now
      const added = result.status === 'done' ? result.decisions.decisions[nodeId]?.new_ideas?.map(n => n.id) ?? [] : [];
      await reload([nodeId, ...added]);
    },
    undo: async nodeId => {
      const result = await afterFailure(() => api.undoReflectionReview(runId, nodeId));
      if (result.status === 'changed') await reload([]);
      checkWrite('Undo', result, true);
      await reload([nodeId]);
    },
    keep: nodeId => decide(nodeId, 'kept'),
    skip: nodeId => decide(nodeId, 'skipped'),
    retryPlainDescription: async nodeId => {
      await requestPlainDescriptions(() => useTaxonomyStore.getState(), [nodeId]);
      const job = usePlainDescriptionStore.getState().jobs[nodeId];
      await reread();
      if (job?.reason) throw refused('Write the plain description of', job.reason);
    },
    openIdea,
  };
}
