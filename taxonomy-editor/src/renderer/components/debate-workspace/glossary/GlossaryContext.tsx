// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: the debate's merged glossary for the transcript and the synthesis. The generated layer is `session.glossary`
// (already in the loaded session); the admin layer comes from the bridge (`loadDebateGlossary`, Rosetta Stone t/1531).
// A failed load leaves the text unmarked and shows the reader nothing (WARN logged, spec §2). No provider = no marks.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { mergeGlossaryLayers } from './matcher';
import { glossaryBridge } from './glossaryBridge';
import type { DebateGlossary, DebateGlossaryEntry } from './types';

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
  /** Replace the admin layer's entries. Resolves to the new version; rejects with the bridge's typed error. */
  saveAdmin: (entries: DebateGlossaryEntry[]) => Promise<string>;
}

const EMPTY: DebateGlossaryEntry[] = [];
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

  const reload = useCallback(async () => {
    if (!debateId) return;
    const bridge = glossaryBridge();
    if (!bridge) { setAdmin(EMPTY); return; }
    try {
      const r = await bridge.loadDebateGlossary(debateId, community ? { community: true } : undefined);
      setAdmin(r.admin?.entries ?? EMPTY);
      setVersion(r.version);
    } catch (err) {
      setAdmin(EMPTY);
      const e = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-glossary', level: 'warn',
        message: `Glossary admin layer did not load for ${debateId}; the text is shown without admin terms (WARN: fallback)`,
        error: { name: e.name, message: e.message, stack: e.stack },
      });
    }
  }, [debateId, community]);

  useEffect(() => { setAdmin(EMPTY); setVersion(''); void reload(); }, [reload]);

  const saveAdmin = useCallback(async (entries: DebateGlossaryEntry[]) => {
    const bridge = glossaryBridge();
    if (!bridge || !debateId) throw new Error('Glossary saving is not available in this build.');
    const glossary: DebateGlossary = { schema_version: 1, debate_id: debateId, entries };
    const r = await bridge.saveDebateGlossary(debateId, glossary, version);
    setAdmin(entries);
    setVersion(r.newVersion);
    return r.newVersion;
  }, [debateId, version]);

  const gen = generated ?? EMPTY;
  const value = useMemo<GlossaryState | null>(() => {
    if (!debateId) return null;
    return { entries: mergeGlossaryLayers(gen, admin), admin, generated: gen, version, debateId, community, reload, saveAdmin };
  }, [debateId, gen, admin, version, community, reload, saveAdmin]);

  return <GlossaryContext.Provider value={value}>{children}</GlossaryContext.Provider>;
}
