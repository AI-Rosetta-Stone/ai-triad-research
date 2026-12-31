// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3924: runs the shared meaning check (lib) on the wording about to be saved, with what hangs under the idea.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import type { IdeaText } from '@lib/debate/ideaChanges';
import { checkMeaningChange, type AttachedCounts, type MeaningCheck } from '@lib/debate/reflectionReview/meaningChange';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import { allNodesById } from '../../../hooks/useTaxonomyStore/superseded';
import { useDebateStore } from '../../../hooks/useDebateStore';
import type { ReflectionEdit, ReflectionResult } from '../../../hooks/useDebateStore/types';
import type { NewItem, Rewrite } from './RewriteParts';
import { proposedText } from './rewriteModel';

/** Only a change to the wording of an idea that exists is checked: not a new item, and not a retirement. */
export const changesWording = (edit: ReflectionEdit): boolean => edit.edit_type === 'revise' || edit.edit_type === 'qualify';

function warn(message: string, nodeId: string, err: unknown): void {
  const error = err instanceof Error ? err : new Error(String(err));
  getGlobalRecorder()?.record({ type: 'system.error', component: 'meaning-check', level: 'warn', message: `WARN: ${message}`, data: { nodeId }, error: { name: error.name, message: error.message, stack: error.stack } });
}

async function linksOf(nodeId: string): Promise<number> {
  await useTaxonomyStore.getState().loadEdges();
  const file = useTaxonomyStore.getState().edgesFile;
  if (!file) throw new Error('the links file did not load');
  return file.edges.filter(e => (e.source === nodeId || e.target === nodeId) && e.status !== 'rejected').length;
}

/** What hangs under the idea. `failed` when a count could not be read, so a zero there means nothing. */
async function attachedTo(nodeId: string): Promise<{ attached: AttachedCounts; failed: boolean }> {
  let failed = false;
  const count = async (read: () => Promise<number>): Promise<number> => {
    try { return await read(); } catch (err) {
      failed = true;
      const error = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({ type: 'system.error', component: 'meaning-check', level: 'warn', message: 'WARN: could not count what is attached to the idea', data: { nodeId }, error: { name: error.name, message: error.message, stack: error.stack } });
      return 0;
    }
  };
  const attached = {
    children: await count(async () => [...allNodesById(useTaxonomyStore.getState()).values()].filter(n => (n as { parent_id?: string | null }).parent_id === nodeId).length),
    sources: await count(async () => (await api.getNodeSources(nodeId)).sources.length),
    links: await count(() => linksOf(nodeId)),
  };
  return { attached, failed };
}

/** Would saving `next` over `current` turn the idea into a different one? Never throws. */
export async function runMeaningCheck(nodeId: string, current: IdeaText, next: IdeaText): Promise<MeaningCheck> {
  const { attached, failed } = await attachedTo(nodeId);
  const check = await checkMeaningChange(current, next, attached,
    // Our own model only (this computer on the desktop, our server on the website): no wording goes to an outside service.
    async texts => (await api.computeEmbeddings(texts, undefined, { localOnly: true })).vectors,
    err => warn('could not compare the old and new descriptions', nodeId, err));
  const nothingCounted = attached.children + attached.sources + attached.links === 0;
  return failed && nothingCounted ? { ...check, unchecked: true } : check;
}

/**
 * The check for one card, redone when the wording changes. `current` null means there is nothing to check.
 * `paused` while the card saves, since the save itself changes the idea.
 */
export function useMeaningCheck(nodeId: string | null, current: IdeaText | null, next: IdeaText, paused: boolean): { checking: boolean; check: MeaningCheck | null } {
  const active = !!nodeId && !!current;
  const signature = active ? JSON.stringify([nodeId, current.label, current.description, next.label, next.description]) : '';
  const [done, setDone] = useState<{ signature: string; check: MeaningCheck | null }>({ signature: '', check: null });
  useEffect(() => {
    if (!nodeId || !current || paused) return;
    let live = true;
    // A short wait while the person is typing; the first check starts at once.
    const timer = setTimeout(() => {
      void runMeaningCheck(nodeId, current, next).then(check => { if (live) setDone({ signature, check }); });
    }, done.check ? 400 : 0);
    return () => { live = false; clearTimeout(timer); };
    // `signature` is the content of `current` and `next`, both rebuilt every render.
  }, [signature, paused]);
  if (!active) return { checking: false, check: null };
  return { checking: !paused && done.signature !== signature, check: done.signature === signature ? done.check : null };
}

export const editCardId = (pover: string, editIndex: number): string => `rp-edit-${pover}-${editIndex}`;

/** What a card's warning and buttons need to know about the check. */
export interface CardMeaning {
  check: MeaningCheck | null;
  checking: boolean;
  warned: boolean;
  /** The id of the warning, for the buttons it describes. */
  warningId: string;
  /** The idea's title, on the rewrite screen only, which names it. */
  title: string | undefined;
  saveAsNew: () => void;
  /** The "Add as a new item instead" button's own state; none while the warning offers the same thing. */
  addInstead: NewItem | undefined;
}

/**
 * The apply button as the check leaves it: off while checking, and not the main button once it warns. A warned card's
 * button says what it does, unless it is off or an armed override has its own words.
 */
export function withMeaning<B extends { off: string | null; offId: string | undefined; className: string; label: string }>(
  button: B, meaning: CardMeaning, armed: boolean,
): B & { blocked: boolean; describedBy: string | undefined } {
  const { checking, warned, warningId } = meaning;
  const base = { ...button, blocked: !!button.off || checking, describedBy: button.offId ?? (warned ? warningId : undefined) };
  if (checking) return { ...base, label: 'Checking…' };
  if (!warned) return base;
  return { ...base, className: 'btn rp-btn-approve', label: button.off || armed ? button.label : 'Change this idea anyway' };
}

/** Checks the wording this card would save, and remembers what it compared and any warning it shows. */
export function useCardMeaning({ edit, pover, editIndex, rewrite, paused, editing, editedLabel, editedDescription }: {
  edit: ReflectionEdit; pover: string; editIndex: number; rewrite: Rewrite; paused: boolean;
  /** The person's own text on a plain card, used while they are editing it. */
  editing: boolean; editedLabel: string; editedDescription: string;
}): CardMeaning {
  const note = useDebateStore(s => s.noteMeaningCheck);
  // A rewrite compares with the idea as it was before this card's own write (`rewrite.current`).
  const current = edit.status === 'pending' && changesWording(edit) ? rewrite.current : null;
  const next = rewrite.actions?.save.text ?? (editing ? { label: editedLabel, description: editedDescription } : proposedText(edit));
  const { checking, check } = useMeaningCheck(edit.node_id, current, next, paused);
  const warned = !!check && check.rules.length > 0;
  useEffect(() => {
    // Nothing to keep when the descriptions were not compared and no rule warned.
    if (check) note(pover, editIndex, warned || check.similarity !== null ? { similarity: check.similarity, rules: check.rules } : null);
    // Keyed on the figures: `check` is a new object after each run, and `note` rewrites `edit`.
  }, [!!check, check?.similarity, check?.rules.join()]);
  return {
    check, checking, warned,
    warningId: `${editCardId(pover, editIndex)}-meaning`,
    title: rewrite.actions ? rewrite.current?.label : undefined,
    saveAsNew: () => rewrite.newItem.openWith(next),
    addInstead: warned ? undefined : rewrite.newItem,
  };
}

/** The cards of the pending changes to existing ideas that would warn. A check that can't run flags nothing. */
export async function flaggedEditCards(reflections: readonly ReflectionResult[]): Promise<string[]> {
  const flagged: string[] = [];
  try {
    const nodes = allNodesById(useTaxonomyStore.getState());
    for (const r of reflections) {
      for (const [i, edit] of r.edits.entries()) {
        const node = edit.status === 'pending' && changesWording(edit) && edit.node_id ? nodes.get(edit.node_id) : undefined;
        if (!node) continue;
        const check = await runMeaningCheck(node.id, { label: node.label, description: node.description }, proposedText(edit));
        if (check.rules.length > 0) flagged.push(editCardId(r.pover, i));
      }
    }
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    getGlobalRecorder()?.record({ type: 'system.error', component: 'meaning-check', level: 'warn', message: 'WARN: could not check the changes left by Approve All', error: { name: error.name, message: error.message, stack: error.stack } });
  }
  return flagged;
}
