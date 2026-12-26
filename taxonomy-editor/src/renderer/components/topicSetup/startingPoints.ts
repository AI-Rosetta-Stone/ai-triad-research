// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 (docs/ux/new-topic-flow.md 3.4, step 4): the drafted starting points and the person's choices about them.
// A choice stays in the stage's draft until it is applied; the seed file only ever changes through the command (t/3148#10).

import type { TopicSeedProposal } from '../../../shared/topicSetupContract';

export interface Choice { approve: boolean; label?: string }
export type Choices = Record<string, Choice>;
export type PointState = 'undecided' | 'accepted' | 'edited' | 'rejected';
export const SITUATIONS = 'situations';
export const STATE_WORDS: Record<PointState, string> = { undecided: 'Not decided', accepted: 'Accepted', edited: 'Edited', rejected: 'Rejected' };
export const CATEGORIES = ['Beliefs', 'Desires', 'Intentions'];

export interface Point {
  key: string; file: string; index: number;
  pov: string; category: string; label: string; description: string;
  interpretations: [string, string][];
  state: PointState;
  /** The command has carried it out, so it can no longer change here. */
  applied: boolean;
}

export interface SeedFile { file: string; proposals: TopicSeedProposal[] }

function stateOf(proposal: TopicSeedProposal, choice: Choice | undefined): { state: PointState; applied: boolean } {
  if (proposal.status === 'approved') return { state: 'accepted', applied: true };
  if (proposal.status === 'rejected') return { state: 'rejected', applied: true };
  if (!choice) return { state: 'undecided', applied: false };
  if (!choice.approve) return { state: 'rejected', applied: false };
  return { state: choice.label ? 'edited' : 'accepted', applied: false };
}

export function pointsFrom(files: SeedFile[], choices: Choices): Point[] {
  return files.flatMap(({ file, proposals }) => proposals.map(proposal => {
    const key = `${file}#${proposal.index}`;
    const choice = choices[key];
    const read = proposal.interpretations;
    return {
      key, file, index: proposal.index,
      pov: proposal.pov,
      category: proposal.category ?? '',
      label: choice?.label ?? proposal.label,
      description: proposal.description,
      interpretations: read && typeof read === 'object' ? Object.entries(read as Record<string, unknown>).map(([camp, text]) => [camp, String(text)] as [string, string]) : [],
      ...stateOf(proposal, choice),
    };
  }));
}

export interface PointGroup { id: string; pov: string; category: string; points: Point[] }

/** By perspective, in the topic's order, then by category. Situations have no category. */
export function groupsOf(points: Point[], camps: string[]): PointGroup[] {
  const order = [...camps, SITUATIONS];
  const rank = (p: Point) => order.indexOf(p.pov) * 10 + CATEGORIES.indexOf(p.category);
  const groups = new Map<string, PointGroup>();
  for (const point of [...points].sort((a, b) => rank(a) - rank(b))) {
    const id = `${point.pov}/${point.category}`;
    const group = groups.get(id) ?? { id, pov: point.pov, category: point.category, points: [] };
    group.points.push(point);
    groups.set(id, group);
  }
  return [...groups.values()];
}

/** What the command is given, one run per seed file: only the choices it has not carried out. */
export function decisionsByFile(points: Point[], choices: Choices): { File: string; Decision: (Choice & { index: number })[] }[] {
  const byFile = new Map<string, (Choice & { index: number })[]>();
  for (const point of points) {
    const choice = choices[point.key];
    if (point.applied || !choice) continue;
    const list = byFile.get(point.file) ?? [];
    list.push({ index: point.index, approve: choice.approve, ...(choice.approve && choice.label ? { label: choice.label } : {}) });
    byFile.set(point.file, list);
  }
  return [...byFile].map(([File, Decision]) => ({ File, Decision }));
}

/** A failure's reason can be a block (Goal, Error, Location, Resolve): a person is shown the error line. */
export function errorLine(reason: string): string {
  const lines = reason.split('\n').map(line => line.trim()).filter(Boolean);
  const error = lines.find(line => /^error:/i.test(line));
  return error ? error.replace(/^error:\s*/i, '') : lines[0] ?? '';
}
