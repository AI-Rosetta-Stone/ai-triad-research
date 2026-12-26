// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3497: a step's save that failed after its screen had gone. Kept here so the next setup screen can say it.

import { useSyncExternalStore } from 'react';
import type { StageId } from './setupTypes';

let lost: readonly StageId[] = [];
const listeners = new Set<() => void>();
const subscribe = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell); }; };

function set(next: readonly StageId[]): void {
  lost = next;
  listeners.forEach(tell => tell());
}

export const reportLostSave = (stage: StageId) => set([...lost.filter(s => s !== stage), stage]);
export const clearLostSave = (stage: StageId) => { if (lost.includes(stage)) set(lost.filter(s => s !== stage)); };
export const useLostSaves = () => useSyncExternalStore(subscribe, () => lost);
