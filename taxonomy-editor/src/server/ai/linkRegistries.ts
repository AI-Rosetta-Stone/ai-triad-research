// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1621 (t/1616 C, HLD §4, §5, §10): the server side of the glossary link registries. Two lib shapes meet here:
//   - Shared Lib's loadLinkRegistries / searchLinkTargets (t/1620) take { kind, items } per registry, for SEARCH;
//   - Debate Engine's resolveLinkCard / checkGlossaryLinksExist (t/1619) take synchronous lookups, for CARDS and the PUT check.
// Both are built from the SAME loaded data, through the storage backend (github-api on hosted), never fs. Every registry is read
// pinned to main by its fileIO reader, so the four are consistent with each other. Each kind fails alone: a registry that will not
// load is { kind, error } for search and is simply absent from the lookups (a card for it is found:false with a WARN; the PUT is
// refused 503, never "does not exist"). The raw data is cached for a short TTL because loadDictionary has no cache of its own.

import { loadLinkRegistries } from '../../../../lib/linkTargets/loadLinkRegistries.js';
import { entityToItem, orgToItem, termToItem, lineageToItem } from '../../../../lib/linkTargets/items.js';
import { LINK_KINDS, type LinkItem, type LinkKind, type RegistryResult } from '../../../../lib/linkTargets/types.js';
import { makeLineageLookup, type LinkRegistries, type RegistryRecord } from '../../../../lib/debate/glossaryLinks.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';

/** What a client is told when a registry will not load: never the reader's message, which can name a path or a store. */
export const REGISTRY_UNAVAILABLE = 'unavailable';

function unavailable(kind: LinkKind, problem: string): ActionableError {
  return new ActionableError({
    goal: `Load the ${kind} link registry`,
    problem,
    location: 'server/ai/linkRegistries.ts',
    nextSteps: ['Check that the registry file is present and readable on main', 'Retry; the glossary shows the term without a card until it loads'],
  });
}

const TTL_MS = 30_000;

/** The raw registry readers. A reader may throw or return null (the file is absent): both are "this registry is unavailable". */
export interface LinkRegistryReaders {
  entities(): Promise<Map<string, RegistryRecord & { id: string; name: string }> | null>;
  organizations(): Promise<Array<RegistryRecord & { id: string; name: string }>>;
  terms(): Promise<Array<RegistryRecord & { canonical_form: string; display_form: string }>>;
  lineage(): Promise<{ mapping: Record<string, { l1?: string; l2?: string }>; categories?: { id: string; label: string }[]; level2_categories?: { id: string; label: string }[] } | null>;
}

export interface ServerLinkRegistries {
  /** For searchLinkTargets, one result per requested kind. */
  search: Partial<Record<LinkKind, RegistryResult>>;
  /** For resolveLinkCard and checkGlossaryLinksExist. A kind that failed to load is absent. */
  lookups: LinkRegistries;
  /** The kinds that failed to load, with the reason, for the caller's refusal or WARN. */
  failed: Partial<Record<LinkKind, string>>;
}

type Raw = {
  entity?: Map<string, RegistryRecord & { id: string; name: string }>;
  organization?: Map<string, RegistryRecord & { id: string; name: string }>;
  vocabulary?: Map<string, RegistryRecord & { canonical_form: string; display_form: string }>;
  lineage?: NonNullable<Awaited<ReturnType<LinkRegistryReaders['lineage']>>>;
};

async function readKind<K extends LinkKind>(kind: K, readers: LinkRegistryReaders): Promise<NonNullable<Raw[K]>> {
  if (kind === 'entity') {
    const m = await readers.entities();
    if (!m) throw unavailable('entity', 'the entity registry is not available');
    return m as unknown as NonNullable<Raw[K]>;
  }
  if (kind === 'organization') return new Map((await readers.organizations()).map((o) => [o.id, o])) as unknown as NonNullable<Raw[K]>;
  if (kind === 'vocabulary') return new Map((await readers.terms()).map((t) => [t.canonical_form, t])) as unknown as NonNullable<Raw[K]>;
  const l = await readers.lineage();
  if (!l || typeof l.mapping !== 'object' || l.mapping === null) throw unavailable('lineage', 'the lineage registry is not available');
  return l as unknown as NonNullable<Raw[K]>;
}

const cache = new Map<LinkKind, { at: number; raw: Raw[LinkKind] }>();

async function rawFor(kind: LinkKind, readers: LinkRegistryReaders, now: number): Promise<NonNullable<Raw[LinkKind]>> {
  const hit = cache.get(kind);
  if (hit && now - hit.at < TTL_MS) return hit.raw as NonNullable<Raw[LinkKind]>;
  const raw = await readKind(kind, readers);
  cache.set(kind, { at: now, raw });
  return raw;
}

const itemsOf = (kind: LinkKind, raw: NonNullable<Raw[LinkKind]>): LinkItem[] => {
  if (kind === 'entity') return [...(raw as NonNullable<Raw['entity']>).values()].flatMap((e) => entityToItem(e as never) ?? []);
  if (kind === 'organization') return [...(raw as NonNullable<Raw['organization']>).values()].map((o) => orgToItem(o as never));
  if (kind === 'vocabulary') return [...(raw as NonNullable<Raw['vocabulary']>).values()].map((t) => termToItem(t as never));
  return Object.keys((raw as NonNullable<Raw['lineage']>).mapping).map(lineageToItem);
};

function lookupsFrom(loaded: Partial<Raw>): LinkRegistries {
  const out: LinkRegistries = {};
  if (loaded.entity) { const m = loaded.entity; out.entity = (id) => m.get(id); }
  if (loaded.organization) { const m = loaded.organization; out.organization = (id) => m.get(id); }
  if (loaded.vocabulary) { const m = loaded.vocabulary; out.vocabulary = (cf) => m.get(cf); }
  if (loaded.lineage) out.lineage = makeLineageLookup(loaded.lineage);
  return out;
}

/** Load the requested registries (all four when `kinds` is omitted). Never throws: a registry that fails is in `failed`. */
export async function loadServerRegistries(readers: LinkRegistryReaders, kinds: readonly LinkKind[] = LINK_KINDS, now: number = Date.now()): Promise<ServerLinkRegistries> {
  const loaded: Partial<Raw> = {};
  const sources: Parameters<typeof loadLinkRegistries>[1] = {};
  for (const kind of kinds) {
    sources[kind] = async () => {
      const raw = await rawFor(kind, readers, now);
      (loaded as Record<string, unknown>)[kind] = raw;
      return itemsOf(kind, raw);
    };
  }
  const search = await loadLinkRegistries(kinds, sources);
  const failed: Partial<Record<LinkKind, string>> = {};
  for (const kind of kinds) {
    const r = search[kind];
    if (r && 'error' in r) {
      // The reader's message goes to the log only; the client gets a fixed word (it can name a path or a store).
      log.api.warn({ component: 'link-registries', kind, err: r.error.slice(0, 200) }, 'Glossary link registry could not be loaded; it is reported as unavailable, never as empty');
      failed[kind] = REGISTRY_UNAVAILABLE;
      search[kind] = { kind, error: REGISTRY_UNAVAILABLE };
    }
  }
  return { search, lookups: lookupsFrom(loaded), failed };
}

/** The production readers: the same storage-backend readers the rest of the server uses (lazy imports keep route loading light). */
export function productionLinkRegistryReaders(): LinkRegistryReaders {
  return {
    entities: async () => (await import('../storage/fileIO.js')).readEntityRegistry() as never,
    organizations: async () => (await (await import('../organizations.js')).listOrganizations()) as never,
    terms: async () => (await (await import('../storage/fileIO.js')).loadDictionary()).standardized as never,
    lineage: async () => (await (await import('../storage/fileIO.js')).readLineageCategories()) as never,
  };
}

/** Test seam: forget the cached registries. */
export function _resetLinkRegistryCacheForTest(): void { cache.clear(); }
