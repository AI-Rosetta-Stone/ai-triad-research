// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: the debate's merged glossary for the transcript and the synthesis. The generated layer is `session.glossary`
// (already in the loaded session); the admin layer comes from the bridge (`loadDebateGlossary`, Rosetta Stone t/1531).
// A failed load leaves the text unmarked and shows the reader nothing (WARN logged, spec §2). No provider = no marks.

import { createContext, startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { mergeGlossaryLayers } from './matcher';
import { glossaryBridge } from './glossaryBridge';
import { loadRegistry, loadOrganizations } from './entityRegistry';
import { ambiguousSurfaces, entityMarkEntry, isEntityMarkId, isOrgMarkId, makeMarkMatcher, orgMarkEntry, ENTITY_MARK_PREFIX, ORG_MARK_PREFIX, type MarkMatcher } from './entityMarks';
import type { Organization } from '@lib/organizations/types';
import type { EntityRegistryRow } from '@lib/debate/entityMentions';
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
  /** Where to mark in a text: the entries' matches, plus the registry's entities once it has loaded (t/1697). */
  markMatches: MarkMatcher;
  /** The registry's entities by id, for the card of an entity mark (empty until the registry has loaded). */
  entityRows: ReadonlyMap<string, EntityRegistryRow>;
  /** t/1921: the organizations by id, for the card of an organization mark (empty until they have loaded, and when links to organizations are off). */
  orgRows: ReadonlyMap<string, Organization>;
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
  return useMemo(() => {
    if (!id || !g) return undefined;
    if (isEntityMarkId(id)) { const row = g.entityRows.get(id.slice(ENTITY_MARK_PREFIX.length)); return row ? entityMarkEntry(row) : undefined; }
    if (isOrgMarkId(id)) { const org = g.orgRows.get(id.slice(ORG_MARK_PREFIX.length)); return org ? orgMarkEntry(org) : undefined; }
    return g.entries.find(e => e.id === id);
  }, [g, id]);
}

/** t/1921: the organizations for the inline marks, only where this build lets a glossary link to an organization (caps.nonEntityLinks). A failure is logged (WARN: fallback) and the text carries no organization marks. */
function useOrganizations(debateId: string | undefined, enabled: boolean): Organization[] | null {
  const [orgs, setOrgs] = useState<Organization[] | null>(null);
  useEffect(() => {
    const bridge = glossaryBridge();
    if (!debateId || !enabled || !bridge || typeof bridge.getLinkCapabilities !== 'function') { setOrgs(null); return; }
    let live = true;
    // Organization marks are gated on the same flag as links to organizations (caps.nonEntityLinks).
    void (async () => {
      try {
        const caps = await bridge.getLinkCapabilities();
        if (!live || !caps.nonEntityLinks) { if (live) setOrgs(null); return; }
        const rows = await loadOrganizations();
        // t/3719: a new list re-marks every turn, so React may break that work up and stay responsive.
        if (live) startTransition(() => setOrgs(rows));
      } catch (err) {
        if (!live) return;
        const e = err instanceof Error ? err : new Error(String(err));
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'debate-glossary', level: 'warn',
          message: `The organizations or link capabilities could not be read for ${debateId}; organizations are not marked in the text (WARN: fallback)`,
          error: { name: e.name, message: e.message, stack: e.stack },
        });
        setOrgs(null);
      }
    })();
    return () => { live = false; };
  }, [debateId, enabled]);
  return orgs;
}

/** Each surface the matcher refused as ambiguous (two registry items claim it) is logged once per debate at debug level; it is never guessed (t/1886). */
function useAmbiguityLog(debateId: string | undefined, registry: EntityRegistryRow[] | null, orgs: Organization[] | null): void {
  const logged = useRef<string | null>(null);
  useEffect(() => {
    if (!debateId || !registry || !orgs || logged.current === debateId) return;
    logged.current = debateId;
    for (const a of ambiguousSurfaces(registry, orgs)) getGlobalRecorder()?.record({ type: 'lifecycle', component: 'debate-glossary', level: 'debug', message: a.note });
  }, [debateId, registry, orgs]);
}

/** The registry for the inline entity marks. Until it arrives (or when it cannot be read) the text carries glossary marks only; a failure is logged (WARN: fallback). */
function useEntityRegistry(debateId: string | undefined, enabled: boolean): EntityRegistryRow[] | null {
  const [rows, setRows] = useState<EntityRegistryRow[] | null>(null);
  useEffect(() => {
    if (!debateId || !enabled) { setRows(null); return; }
    let live = true;
    // t/3719: a new list re-marks every turn, so React may break that work up and stay responsive.
    loadRegistry().then(r => { if (live) startTransition(() => setRows(r)); }).catch((err: unknown) => {
      if (!live) return;
      const e = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-glossary', level: 'warn',
        message: `The entity registry could not be read for ${debateId}; entities are not marked in the text (WARN: fallback)`,
        error: { name: e.name, message: e.message, stack: e.stack },
      });
      setRows(null);
    });
    return () => { live = false; };
  }, [debateId, enabled]);
  return rows;
}

export function GlossaryProvider({ debateId, generated, community, entityMarks = false, children }: {
  debateId: string | undefined;
  generated: DebateGlossaryEntry[] | undefined;
  community: boolean;
  /** Also mark the registry's entities in running text (t/1697). Off by default: the registry is then not fetched by the provider. */
  entityMarks?: boolean;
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
  const registry = useEntityRegistry(debateId, entityMarks);
  const orgs = useOrganizations(debateId, entityMarks);
  useAmbiguityLog(debateId, registry, orgs);
  const value = useMemo<GlossaryState | null>(() => {
    if (!debateId) return null;
    const entries = mergeGlossaryLayers(gen, admin);
    const entityRows = new Map((registry ?? []).map(r => [r.id, r] as const));
    const orgRows = new Map((orgs ?? []).map(o => [o.id, o] as const));
    return { entries, admin, generated: gen, version, debateId, community, reload, saveAdmin, cards, markMatches: makeMarkMatcher(entries, registry, orgs), entityRows, orgRows };
  }, [debateId, gen, admin, version, community, reload, saveAdmin, cards, registry, orgs]);

  return <GlossaryContext.Provider value={value}>{children}</GlossaryContext.Provider>;
}
