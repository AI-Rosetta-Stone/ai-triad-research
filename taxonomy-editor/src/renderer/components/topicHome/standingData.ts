// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3195 (docs/ux/new-topic-flow.md 5): Topic Home draws what Get-TopicStatus and Get-TopicCoverage answer and computes nothing
// of its own beyond adding the three evidence classes to their total.

import { useEffect, useSyncExternalStore } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TopicStatus, TopicWriteCommand } from '../../../shared/topicSetupContract';

export interface CoverageCell { camp: string; subtopic: string; documents: number; sourcedNodes: number }
export interface Named { id: string; label: string }
export interface Standing { status: TopicStatus; cells: CoverageCell[]; camps: Named[]; subtopics: Named[] }
/** The second, slower ask (t/3195#3): nothing is said while it runs or when the index is current. */
export type IndexCheck = 'waiting' | 'current' | 'stale' | 'failed';

/** The command's result, or null with a WARN: the page then shows nothing new, and the usual Home stays as it is. */
async function run(command: TopicWriteCommand, params: Record<string, unknown> = {}): Promise<unknown> {
  try {
    const answer = await api.runTopicCommand({ runId: crypto.randomUUID(), command, params });
    if (answer.status === 'Completed') return answer.result;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-home', level: 'warn', message: `${command} did not complete: ${answer.error?.problem ?? answer.status}` });
  } catch (err) {
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-home', level: 'warn', message: `${command} could not be run`, error: { name: e.name ?? 'Error', message: String(err), stack: e.stack } });
  }
  return null;
}

/** PowerShell writes a cell's property names with a capital; either spelling is read. */
export function readCells(result: unknown): CoverageCell[] {
  if (!Array.isArray(result)) return [];
  return result.map((raw: Record<string, unknown>) => {
    const cell = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key.toLowerCase(), value]));
    return { camp: String(cell.camp), subtopic: String(cell.subtopic), documents: Number(cell.documents ?? 0), sourcedNodes: Number(cell.sourcednodes ?? 0) };
  });
}

const isStatus = (result: unknown): result is TopicStatus => typeof result === 'object' && result !== null && 'measures' in result && 'stages' in result;

/** The labels the setup files hold; a missing one falls back to the id the cell carries. */
async function names(): Promise<{ camps: Named[]; subtopics: Named[] }> {
  try {
    const [camps, subtopics] = await Promise.all([api.readTopicSetupCamps(), api.readTopicSetupSubtopics()]);
    return {
      camps: camps.state === 'ok' ? camps.camps.map(c => ({ id: c.key, label: c.label })) : [],
      subtopics: subtopics.state === 'ok' ? subtopics.subtopics.subtopics.map(s => ({ id: s.id, label: s.label })) : [],
    };
  } catch (err) {
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-home', level: 'warn', message: 'The topic\'s names could not be read', error: { name: e.name ?? 'Error', message: String(err), stack: e.stack } });
    return { camps: [], subtopics: [] };
  }
}

async function checkIndex(): Promise<IndexCheck> {
  const result = await run('Get-TopicStatus', { CheckIndex: true });
  if (!isStatus(result) || result.measures.indexCurrent === null) return 'failed';
  return result.measures.indexCurrent ? 'current' : 'stale';
}

/** `reading` until the status answers; `failed` when it cannot be read. The hosted app asks nothing: `absent`. */
export type Reading = 'absent' | 'reading' | 'failed';
interface Kept { standing: Standing | null; index: IndexCheck; reading: Reading }

// Home is unmounted by every other tab, and an answer takes many seconds, so the last one is kept for the life of the page:
// it is drawn at once on return and refreshed behind. A topic switch restarts the app, so it is never another topic's.
const start = (): Kept => ({ standing: null, index: 'waiting', reading: import.meta.env.VITE_TARGET === 'web' ? 'absent' : 'reading' });
let kept = start();
let asking = false;
const listeners = new Set<() => void>();

function keep(next: Partial<Kept>): void {
  kept = { ...kept, ...next };
  listeners.forEach(tell => tell());
}

const subscribe = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell); }; };

/** One run at a time: a return while one is going waits for that one. */
async function refresh(): Promise<void> {
  if (asking || kept.reading === 'absent') return;
  asking = true;
  try {
    if (!kept.standing) keep({ reading: 'reading' });
    const status = await run('Get-TopicStatus');
    if (!isStatus(status)) { // run() has recorded why; an answer already shown stays
      if (!kept.standing) keep({ reading: 'failed' });
      return;
    }
    const [cells, labels] = await Promise.all([run('Get-TopicCoverage'), names()]);
    keep({ standing: { status, cells: cells === null && kept.standing ? kept.standing.cells : readCells(cells), ...labels } });
    keep({ index: await checkIndex() });
  } finally {
    asking = false;
  }
}

export function useStanding(): Kept {
  const state = useSyncExternalStore(subscribe, () => kept);
  useEffect(() => { void refresh(); }, []);
  return state;
}

/** TEST ONLY. */
export function resetStandingForTests(): void {
  kept = start();
  asking = false;
}
