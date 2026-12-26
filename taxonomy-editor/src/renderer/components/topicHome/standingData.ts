// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3195 (docs/ux/new-topic-flow.md 5): Topic Home draws what Get-TopicStatus and Get-TopicCoverage answer and computes nothing
// of its own beyond adding the three evidence classes to their total.

import { useEffect, useState } from 'react';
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

/** PowerShell writes some property names with a capital (State, Measures); the contract's are lower case. */
function lowerFirst(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(lowerFirst);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key.charAt(0).toLowerCase() + key.slice(1), lowerFirst(child)]));
}

export function readStatus(result: unknown): TopicStatus | null {
  const read = lowerFirst(result);
  return typeof read === 'object' && read !== null && 'measures' in read && 'stages' in read ? read as TopicStatus : null;
}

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
  const result = readStatus(await run('Get-TopicStatus', { CheckIndex: true }));
  if (!result || result.measures.indexCurrent === null) return 'failed';
  return result.measures.indexCurrent ? 'current' : 'stale';
}

/** Null until the status is known, and for good where the commands cannot run (the hosted app). */
export function useStanding(): { standing: Standing | null; index: IndexCheck } {
  const [standing, setStanding] = useState<Standing | null>(null);
  const [index, setIndex] = useState<IndexCheck>('waiting');
  useEffect(() => {
    if (import.meta.env.VITE_TARGET === 'web') return;
    let live = true;
    void (async () => {
      const status = readStatus(await run('Get-TopicStatus'));
      if (!live || !status) return;
      const [cells, labels] = await Promise.all([run('Get-TopicCoverage'), names()]);
      if (!live) return;
      setStanding({ status, cells: readCells(cells), ...labels });
      const checked = await checkIndex();
      if (live) setIndex(checked);
    })();
    return () => { live = false; };
  }, []);
  return { standing, index };
}
