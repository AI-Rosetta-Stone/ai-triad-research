// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3563: an idea's saved wordings as review steps, and the block the model reads. Everything the model is told about a step is
 * measured or recorded; it does not see the debate's claims.
 */

import { compareScope, rewordedPairs, type EmbedTexts, type RewordedPair } from '../editWeighing.js';
import type { PovNode, TextHistoryEntry } from '../taxonomyTypes.js';
import type { ReviewStep } from './types.js';

export type DebateTitleOf = (debateId: string) => string | null;

/** A step with what the model is shown and the review file does not keep. */
export type HistoryStep = ReviewStep & { reworded: RewordedPair[] };

const day = (date: string | undefined): string => (date ?? '').slice(0, 10);

/** Whether reflections have rewritten the idea's description, which is what puts it up for review. */
export function wasRewrittenByReflection(node: PovNode): boolean {
  return (node.description_history ?? []).some(h => h.source === 'debate_reflection' && !!h.previous);
}

interface Wording {
  date: string;
  source: TextHistoryEntry['source'];
  debate_id: string | null;
  reason: string | null;
  description: string;
}

function wordingOf(entry: TextHistoryEntry): Wording {
  return { date: day(entry.date), source: entry.source, debate_id: entry.debate_id ?? null, reason: entry.reason ?? null, description: entry.value };
}

/** The first wording: the history's own, or what the first change replaced. */
function firstWording(history: readonly TextHistoryEntry[], current: string): Wording {
  const [head] = history;
  if (head?.source === 'initial') return wordingOf(head);
  return { date: day(head?.date), source: 'initial', debate_id: null, reason: null, description: head?.previous ?? current };
}

/** Every saved wording, oldest first, ending with the text the idea has now. */
function wordings(node: PovNode): Wording[] {
  const history = node.description_history ?? [];
  const changes = history[0]?.source === 'initial' ? history.slice(1) : history;
  const all = [firstWording(history, node.description), ...changes.map(wordingOf)];
  // Edited by hand without a history entry: the text on the idea is still what a proposal would replace.
  if (all.at(-1)!.description !== node.description) {
    all.push({ date: '', source: 'interactive', debate_id: null, reason: null, description: node.description });
  }
  return all;
}

/** The label in force on a day. */
function labelOn(node: PovNode, date: string, last: boolean): string {
  if (last) return node.label;
  const history = node.label_history ?? [];
  const known = history.filter(h => day(h.date) <= date).at(-1)?.value;
  return known ?? history[0]?.previous ?? history[0]?.value ?? node.label;
}

async function measured(before: string | undefined, after: string, embed: EmbedTexts): Promise<Pick<ReviewStep, 'scope_checked' | 'direction' | 'lost' | 'added' | 'size'>> {
  const scope = before === undefined ? null : await compareScope(before, after, embed);
  if (!scope?.checked) return { scope_checked: false, direction: null, lost: [], added: [], size: 0 };
  return { scope_checked: true, direction: scope.direction, lost: scope.lost, added: scope.added, size: scope.size };
}

/** The steps before the model has judged them. */
export async function reviewSteps(node: PovNode, debateTitle: DebateTitleOf, embed: EmbedTexts): Promise<HistoryStep[]> {
  const all = wordings(node);
  const steps: HistoryStep[] = [];
  for (const [i, w] of all.entries()) {
    steps.push({
      ...w,
      wording: i + 1,
      label: labelOn(node, w.date, i === all.length - 1),
      debate_title: w.debate_id === null ? null : debateTitle(w.debate_id),
      ...await measured(all[i - 1]?.description, w.description, embed),
      reworded: i === 0 ? [] : await rewordedPairs(all[i - 1].description, w.description, embed),
      reason_earns_it: null,
      problem: null,
    });
  }
  return steps;
}

const list = (entries: readonly string[]): string => `[${entries.join('; ')}]`;

function measuredLine(step: HistoryStep): string {
  if (!step.scope_checked) return '    measured: not compared (no "Encompasses" line before it)';
  const parts = [
    step.lost.length > 0 ? `lost ${list(step.lost)}` : '',
    step.added.length > 0 ? `added ${list(step.added)}` : '',
    step.reworded.length > 0 ? `reworded or swapped: ${step.reworded.map(p => `"${p.from}" -> "${p.to}"`).join('; ')}` : '',
  ].filter(Boolean);
  return `    measured by word similarity: ${parts.join('; ') || 'no entry changed'}`;
}

function stepLines(step: HistoryStep): string[] {
  const lines = [`\n[${step.wording}] ${step.date || 'date unknown'}, source: ${step.source}`];
  if (step.debate_id !== null) lines.push(`    debate: ${step.debate_title ?? '(debate not saved)'}`);
  if (step.reason !== null) lines.push(`    reason given then: ${step.reason}`);
  if (step.wording > 1) lines.push(measuredLine(step));
  lines.push(`    label: ${step.label}`, `    text: ${step.description.replace(/\n/g, '\n          ')}`);
  return lines;
}

export function reviewItemBlock(node: PovNode, pov: string, steps: readonly HistoryStep[]): string {
  const record = node.graph_attributes?.debate_tested;
  return [
    `ITEM ${node.id} (${pov}, ${node.category})`,
    `Current label: ${node.label}`,
    '',
    'WORDINGS, oldest first:',
    ...steps.flatMap(stepLines),
    `\nRECORD ACROSS DEBATES: used in ${record?.engagements ?? 0} debates, challenged in ${record?.challenges ?? 0}. (This counts use and challenge. It does not show whether the item's claims won.)`,
  ].join('\n');
}
