// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: the debate's merged glossary for the transcript and the synthesis. The generated layer is `session.glossary`
// (already in the loaded session); the admin layer comes from the bridge (`loadDebateGlossary`, Rosetta Stone t/1531).
// A failed load leaves the text unmarked and shows the reader nothing (WARN logged, spec §2). No provider = no marks.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { mergeGlossaryLayers } from './matcher';
import { glossaryBridge } from './glossaryBridge';
import type { DebateGlossary, DebateGlossaryEntry } from './types';
import type { LinkCards, RegistryAddRequest, SavedDebateGlossary } from '../../../bridge/debateGlossaryTypes';

export interface GlossaryState {
  /** Merged entries to mark (suppressed removed). */
  entries: DebateGlossaryEntry[];
  /** The admin layer as stored, including suppressed entries (the Terms list and the editor work on it). */
  admin: DebateGlossaryEntry[];
  generated: DebateGlossaryEntry[];
  version: string;
  debateId: string;
  community: boolean;
  reload: () => Promise<void>;
  /** Resolved link cards by entry id (t/1625; HLD §5), empty when the server sent none. */
  cards: LinkCards;
  /** Replace the admin layer's entries. Resolves to the new version plus what a registry-add created or the guard refused (a refusal resolves, nothing written);
   *  rejects with the bridge's typed error. */
  saveAdmin: (entries: DebateGlossaryEntry[], opts?: { registryAdd?: RegistryAddRequest[] }) => Promise<SavedDebateGlossary>;
}

const EMPTY: DebateGlossaryEntry[] = [];
const NO_CARDS: LinkCards = {};
const GlossaryContext = createContext<GlossaryState | null>(null);

export function useGlossary(): GlossaryState | null { return useContext(GlossaryContext); }

/** The entry with this id, from the merged list. */
export function useGlossaryEntry(id: string | undefined): DebateGlossaryEntry | undefined {
  const g = useGlossary();
  return useMemo(() => (id && g ? g.entries.find(e => e.id === id) : undefined), [g, id]);
}

export function GlossaryProvider({ debateId, generated, community, children }: {
  debateId: string | undefined;
  generated: DebateGlossaryEntry[] | undefined;
  community: boolean;
  children: ReactNode;
}) {
  const [admin, setAdmin] = useState<DebateGlossaryEntry[]>(EMPTY);
  const [version, setVersion] = useState('');
  const [cards, setCards] = useState<LinkCards>(NO_CARDS);
  const [served, setServed] = useState<DebateGlossaryEntry[]>(EMPTY);
  // A load for a debate that is no longer shown must not write its answer over the current debate's glossary (pre-merge fix 4).
  const currentDebate = useRef(debateId);
  currentDebate.current = debateId;

  const reload = useCallback(async () => {
    if (!debateId) return;
    const bridge = glossaryBridge();
    if (!bridge) { setAdmin(EMPTY); return; }
    try {
      const r = await bridge.loadDebateGlossary(debateId, community ? { community: true } : undefined);
      if (currentDebate.current !== debateId) return;
      setAdmin(r.admin?.entries ?? EMPTY);
      setServed(r.generated ?? EMPTY);
      setVersion(r.version);
      setCards(r.cards ?? NO_CARDS);
    } catch (err) {
      if (currentDebate.current !== debateId) return;
      setAdmin(EMPTY);
      const e = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-glossary', level: 'warn',
        message: `Glossary admin layer did not load for ${debateId}; the text is shown without admin terms (WARN: fallback)`,
        error: { name: e.name, message: e.message, stack: e.stack },
      });
    }
  }, [debateId, community]);

  useEffect(() => { setAdmin(EMPTY); setServed(EMPTY); setVersion(''); setCards(NO_CARDS); void reload(); }, [reload]);

  const saveAdmin = useCallback(async (entries: DebateGlossaryEntry[], opts?: { registryAdd?: RegistryAddRequest[] }): Promise<SavedDebateGlossary> => {
    const bridge = glossaryBridge();
    if (!bridge || !debateId) throw new Error('Glossary saving is not available in this build.');
    const glossary: DebateGlossary = { schema_version: 1, debate_id: debateId, entries };
    const o = { ...(community ? { community: true } : {}), ...(opts?.registryAdd?.length ? { registryAdd: opts.registryAdd } : {}) };
    const r = await bridge.saveDebateGlossary(debateId, glossary, version, Object.keys(o).length ? o : undefined);
    // A refusal RESOLVES with nothing written: the layer and version stay as they were.
    if (r.refused?.length) return { version, refused: r.refused };
    setAdmin(entries);
    setVersion(r.newVersion);
    // A created registry item is linked from its entry by the save: reload to read the linked entry and its card.
    if (r.created?.length) await reload();
    return { version: r.newVersion, created: r.created };
  }, [debateId, version, community, reload]);

  // A community debate's generated layer is the server's filtered one (from the bridge), never the raw session.glossary the debate JSON
  // carries (pre-merge fix 1, t/1524#26); the admin array comes untouched, and both go through the same merge as an own debate.
  const gen = community ? served : (generated ?? EMPTY);
  const value = useMemo<GlossaryState | null>(() => {
    if (!debateId) return null;
    return { entries: mergeGlossaryLayers(gen, admin), admin, generated: gen, version, debateId, community, reload, saveAdmin, cards };
  }, [debateId, gen, admin, version, community, reload, saveAdmin, cards]);

  return <GlossaryContext.Provider value={value}>{children}</GlossaryContext.Provider>;
}
