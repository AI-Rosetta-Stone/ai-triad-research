// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateSession, ArgumentNetworkNode } from '../../../types/debate';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { phaseGuardedSet } from './generation';

/** t/3420: write a check's result on the claim that is in the debate. The analytics step replaces every node with a copy, so
 *  writing only on the object the caller holds loses the result. Found by id and text (t/3523): a debate read back before its
 *  last save finished can give a new claim the same number. False when that happened: the caller adds nothing else under the number (t/3528). */
export function patchAnNode(get: () => any, set: (partial: any) => void, node: { id: string; text: string }, patch: Partial<ArgumentNetworkNode>): boolean {
  Object.assign(node, patch);
  const an = (get().activeDebate as DebateSession | null)?.argument_network;
  const reused = !!an?.nodes.some(n => n.id === node.id && n.text !== node.text);
  if (reused) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: `${node.id} now holds another claim; the check's result is not written` });
    console.warn(`[AN] WARN ${node.id} now holds another claim; the check's result is not written`);
  }
  // Always set, so the view re-renders even when there is no network to patch.
  phaseGuardedSet(get, set, an ? { argument_network: { ...an, nodes: an.nodes.map(n => (n.id === node.id && n.text === node.text ? { ...n, ...patch } : n)) } } : {});
  return !reused;
}
