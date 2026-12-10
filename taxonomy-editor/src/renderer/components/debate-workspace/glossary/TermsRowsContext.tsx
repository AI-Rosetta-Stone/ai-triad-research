// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1602: the Terms section's rows, computed once for the outline item's count and the section itself. Glossary rows draw at once.
// Linked entities' names and types, and the registry entities the debate mentions (Debate Engine's findEntityMentionsAsync, t/1601), arrive
// after the first paint: the rows are added in place and re-sorted by first appearance. The scan is chunked, memoised by debate and
// registry, and aborted when the debate changes or the view unmounts.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { findEntityMentionsAsync, synthesisSections, type EntityMention, type EntityRegistryRow } from '@lib/debate/entityMentions';
import { useGlossary } from './GlossaryContext';
import { glossaryBridge } from './glossaryBridge';
import { forgetRegistry, loadRegistry, registryStamp } from './entityRegistry';
import { buildTermRows, mentionRows, sortRows, type EntityInfo, type TermRow } from './termsSection';

export interface TermsRowsState {
  rows: TermRow[];
  /** Linked entities or the registry scan still running. */
  looking: boolean;
  /** The registry could not be read or scanned: the glossary rows stand, with a Try again. */
  lookupFailed: boolean;
  retry: () => void;
}
const Ctx = createContext<TermsRowsState | null>(null);

/** The structured synthesis of the debate (the last concluding entry that has one), as the Terms scan reads it. Kept here, not imported from SynthesisTop, which would close an import cycle. */
export function synthesisOf(transcript: readonly { type?: string; metadata?: unknown }[] | undefined): unknown {
  for (let i = (transcript?.length ?? 0) - 1; i >= 0; i--) {
    const e = transcript![i];
    const s = e.type === 'concluding' ? (e.metadata as { synthesis?: unknown } | undefined)?.synthesis : undefined;
    if (s && typeof s === 'object') return s;
  }
  return undefined;
}

export function useTermsRows(): TermsRowsState | null { return useContext(Ctx); }

/** t/1809: tells the workspace (which sits above the glossary scope) whether the debate has terms: rows, or a lookup still running. Renders nothing. */
export function TermsAvailabilityReporter({ onChange }: { onChange: (a: { available: boolean; count: number }) => void }) {
  const state = useContext(Ctx);
  const count = state?.rows.length ?? 0;
  const available = count > 0 || !!state?.looking;
  useEffect(() => { onChange({ available, count }); }, [available, count, onChange]);
  return null;
}

const mentionCache = new Map<string, EntityMention[]>();
const MENTION_CACHE_MAX = 8;

/** Test seam: forget what was fetched and scanned. */
export function resetTermsCaches(): void { forgetRegistry(); mentionCache.clear(); }

type Scan = { mentions: EntityMention[]; scanning: boolean; failed: boolean; retry: () => void };

function useEntityMentions(debateId: string | undefined, turnTexts: readonly { turn: number; text: string }[], synthesis: unknown): Scan {
  const [state, setState] = useState<{ mentions: EntityMention[]; scanning: boolean; failed: boolean }>({ mentions: [], scanning: false, failed: false });
  const [attempt, setAttempt] = useState(0);
  const synthKey = useMemo(() => (synthesisSections(synthesis).map(s => s.text.length).join(',')), [synthesis]);
  const turns = turnTexts.length;

  useEffect(() => {
    if (!debateId || turns === 0) { setState({ mentions: [], scanning: false, failed: false }); return; }
    const signal = { aborted: false };
    setState(s => ({ ...s, scanning: true, failed: false }));
    void (async () => {
      try {
        const registry = await loadRegistry();
        if (signal.aborted) return;
        if (!registry) { setState({ mentions: [], scanning: false, failed: false }); return; }
        const key = `${debateId}:${turns}:${synthKey}:${registryStamp()}`;
        let mentions = mentionCache.get(key);
        if (!mentions) {
          mentions = await findEntityMentionsAsync(turnTexts.map(t => ({ content: t.text })), synthesis, registry, { signal });
          if (signal.aborted) return;
          if (mentionCache.size >= MENTION_CACHE_MAX) mentionCache.delete(mentionCache.keys().next().value as string);
          mentionCache.set(key, mentions);
        }
        setState({ mentions, scanning: false, failed: false });
      } catch (err) {
        if (signal.aborted) return;
        const e = err instanceof Error ? err : new Error(String(err));
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'debate-terms', level: 'warn',
          message: `Organizations and people could not be looked up for ${debateId}; the Terms section lists the glossary only (WARN: fallback)`,
          error: { name: e.name, message: e.message, stack: e.stack },
        });
        setState({ mentions: [], scanning: false, failed: true });
      }
    })();
    return () => { signal.aborted = true; };
    // turnTexts and synthesis are read when the effect runs; the debate, its length and the synthesis text sizes are the identity.
  }, [debateId, turns, synthKey, attempt]);

  const retry = useCallback(() => { forgetRegistry(); setAttempt(n => n + 1); }, []);
  return { ...state, retry };
}

export function TermsRowsProvider({ turnTexts, synthesis, children }: { turnTexts: readonly { turn: number; text: string }[]; synthesis?: unknown; children: ReactNode }) {
  const glossary = useGlossary();
  const entries = glossary?.entries;
  const [info, setInfo] = useState<ReadonlyMap<string, EntityInfo>>(new Map());
  const [pending, setPending] = useState(false);
  const refsKey = useMemo(() => [...new Set((entries ?? []).flatMap(e => (e.entity_ref ? [e.entity_ref] : [])))].sort().join(' '), [entries]);
  const scan = useEntityMentions(glossary?.debateId, turnTexts, synthesis);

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

  const synthTexts = useMemo(() => synthesisSections(synthesis).map(s => s.text), [synthesis]);
  const value = useMemo<TermsRowsState | null>(() => {
    if (!entries) return null;
    const glossaryRefs = new Set(entries.flatMap(e => (e.entity_ref ? [e.entity_ref] : [])));
    const rows = sortRows([...buildTermRows(entries, turnTexts, info, glossary?.cards, synthTexts), ...mentionRows(scan.mentions, glossaryRefs)]);
    return { rows, looking: pending || scan.scanning, lookupFailed: scan.failed, retry: scan.retry };
  }, [entries, turnTexts, info, synthTexts, scan.mentions, scan.scanning, scan.failed, scan.retry, pending, glossary?.cards]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
