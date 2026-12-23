// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3014 (PI; Design): "Regenerate phrases & embeddings" is on by default. Approve All follows each card's checkbox, so the panel holds
// the cards a user has unchecked; only revise and qualify edits have the checkbox, and no other type ever regenerates from it.

import { createContext, useContext, useState } from 'react';

export const hasRegenerateToggle = (editType: string): boolean => ['revise', 'qualify'].includes(editType);

/** The cards whose checkbox is off, as `pover#editIndex`. */
export const UncheckedRegenerate = createContext<Set<string>>(new Set());

export const regenerates = (unchecked: ReadonlySet<string>, pover: string, editIndex: number, editType: string): boolean =>
  hasRegenerateToggle(editType) && !unchecked.has(`${pover}#${editIndex}`);

export function useRegenerateChoice(pover: string, editIndex: number): [boolean, (on: boolean) => void] {
  const unchecked = useContext(UncheckedRegenerate);
  const key = `${pover}#${editIndex}`;
  const [on, setOn] = useState(() => !unchecked.has(key));
  return [on, (next: boolean) => {
    if (next) unchecked.delete(key); else unchecked.add(key);
    setOn(next);
  }];
}
