// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3505: what a restart would lose in this window, told to the desktop app so it can ask first. A topic switch forces the windows
// closed past the page's own beforeunload guards, so those are not enough. The web build's bridge ignores this: its browser asks.

import { api } from '@bridge';
import type { SubscribableStore } from './subscriber';

type UnloadReason = Parameters<typeof api.setUnloadReason>[0];

interface Edits { dirty: ReadonlySet<unknown> }
interface Debate { activeDebateId: string | null; debateGenerating: unknown }

/** Reports now, so a reload leaves no old answer behind, and then on every change. Every window reports for itself. */
export function installUnloadReasonReport(taxonomy: SubscribableStore<Edits>, debate: SubscribableStore<Debate>): () => void {
  const reason = (): UnloadReason => {
    const edits = taxonomy.getState().dirty.size > 0;
    const { activeDebateId, debateGenerating } = debate.getState();
    const running = !!activeDebateId && !!debateGenerating; // as the debate store's own guard has it
    if (edits) return running ? 'both' : 'edits';
    return running ? 'debate' : null;
  };
  let told = reason();
  api.setUnloadReason(told);
  api.setTopicDraftWaiting(false);
  const tell = () => {
    const next = reason();
    if (next === told) return;
    told = next;
    api.setUnloadReason(next);
  };
  const stop = [taxonomy.subscribe(tell), debate.subscribe(tell)];
  return () => stop.forEach(unsubscribe => unsubscribe());
}
