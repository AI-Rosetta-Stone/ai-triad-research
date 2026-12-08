// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1602: the Terms section's rows, computed once for the outline item's count and the section itself. Linked entities' names and types come
// from the bridge after the first paint, so the glossary rows draw at once and re-group in place.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useGlossary } from './GlossaryContext';
import { glossaryBridge } from './glossaryBridge';
import { buildTermRows, type EntityInfo, type TermRow } from './termsSection';

export interface TermsRowsState { rows: TermRow[]; /** Linked entities still being looked up. */ looking: boolean }
const Ctx = createContext<TermsRowsState | null>(null);

export function useTermsRows(): TermsRowsState | null { return useContext(Ctx); }

export function TermsRowsProvider({ turnTexts, children }: { turnTexts: readonly { turn: number; text: string }[]; children: ReactNode }) {
  const glossary = useGlossary();
  const entries = glossary?.entries;
  const [info, setInfo] = useState<ReadonlyMap<string, EntityInfo>>(new Map());
  const [pending, setPending] = useState(false);
  const refsKey = useMemo(() => [...new Set((entries ?? []).flatMap(e => (e.entity_ref ? [e.entity_ref] : [])))].sort().join(' '), [entries]);

  useEffect(() => {
    const refs = refsKey ? refsKey.split(' ') : [];
    const bridge = glossaryBridge();
    if (refs.length === 0 || !bridge) { setInfo(new Map()); setPending(false); return; }
    let live = true;
    setPending(true);
    void Promise.all(refs.map(async (r) => [r, await bridge.entityInfo(r)] as const)).then(pairs => {
      if (!live) return;
      setInfo(new Map(pairs.flatMap(([r, i]) => (i ? [[r, i] as const] : []))));
      setPending(false);
    });
    return () => { live = false; };
  }, [refsKey]);

  const value = useMemo<TermsRowsState | null>(() => (entries ? { rows: buildTermRows(entries, turnTexts, info, glossary?.cards), looking: pending } : null), [entries, turnTexts, info, pending, glossary?.cards]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
