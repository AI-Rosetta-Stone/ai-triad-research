// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: what the workspace needs for How (details): the list for this debate, the item shown (an unknown ?how= is the theory page, written back with a
// replace), and the opener. The web build lists only the groups the PI made public (D-111).

import { useCallback, useEffect, useMemo } from 'react';
import type { DebateSession } from '@lib/debate/types';
import { isElectronMode } from '../../bridge';
import { howEntries, resolveHow, THEORY_ID } from './howModel';
import type { HowOutlineModel } from './HowOutline';
import type { HowRequest } from './useDebateView';

export function useHowModel(
  debate: DebateSession | null, view: string, how: HowRequest,
  setHow: (item: string, at?: string) => void, normaliseHow: (item: string) => void,
): { model: HowOutlineModel | null; item: string; at: string | null; open: (item: string, at?: string) => void } {
  const hosted = !isElectronMode();
  const entries = useMemo(() => (debate ? howEntries(debate, hosted) : []), [debate, hosted]);
  const item = resolveHow(how.item, entries);
  // A ?how= that names nothing the list has (a hidden or hosted-only item, a typo) shows the theory page; the entry is rewritten with a replace, no Back step.
  useEffect(() => {
    if (view === 'how' && how.item && how.item !== item) normaliseHow(THEORY_ID);
  }, [view, how.item, item, normaliseHow]);
  const open = useCallback((id: string, at?: string) => setHow(id, at), [setHow]);
  const model = useMemo(() => (debate ? { entries, current: item, onOpen: (id: string) => open(id) } : null), [debate, entries, item, open]);
  return { model, item, at: item === THEORY_ID ? how.at : null, open };
}
