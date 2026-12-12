// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: the glossary bridge (Rosetta Stone t/1531), seen through the shapes the editor wants: the entity search returns a flat list
// with the preselect decision folded in, the draft takes the debate id from the caller. One place to adapt if the bridge shapes move.

import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { EntityRegistryRow } from '@lib/debate/entityMentions';
import type { Organization } from '@lib/organizations/types';
import { rejectedNameMatches, type RejectedMatch } from '../../../../../../lib/linkTargets/rejectedMatches';
import type { DebateGlossary, DebateGlossaryEntry } from './types';
import type { GlossaryLinkCapabilities, LinkCards, LinkTargetSearchRequest, LinkTargetSearchResult, RegistryAddRequest, SavedDebateGlossary } from '../../../bridge/debateGlossaryTypes';

/** `best` is true only for the candidate the server says is safe to preselect (HLD 3.5 step 2). */
export interface SimilarEntity { ref: string; name: string; type: string; description: string; score: number; best?: boolean }

export interface GlossaryBridge {
  loadDebateGlossary(debateId: string, opts?: { community?: boolean }): Promise<{ admin: DebateGlossary | null; version: string; generated?: DebateGlossaryEntry[]; cards?: LinkCards }>;
  saveDebateGlossary(debateId: string, glossary: DebateGlossary, baseVersion: string, opts?: { community?: boolean; registryAdd?: RegistryAddRequest[] }): Promise<{ newVersion: string; created?: SavedDebateGlossary['created']; refused?: SavedDebateGlossary['refused'] }>;
  /** t/1625: one search over every linkable registry. */
  searchLinkTargets(req: LinkTargetSearchRequest): Promise<LinkTargetSearchResult>;
  /** t/1625: what this server or desktop lets a save do (link kinds, registry add). */
  getLinkCapabilities(): Promise<GlossaryLinkCapabilities>;
  draftGlossaryDefinition(debateId: string, req: { term: string; turns?: number[] }): Promise<{ definition: string; source_turns: number[]; model?: string; prompt_version?: string }>;
  findSimilarEntities(query: string): Promise<SimilarEntity[]>;
  /** The linked entity's name for the Terms list; null when it does not resolve. Never throws. */
  entityName(ref: string): Promise<string | null>;
  /** The approved-entity registry rows the Terms section scans the debate for (t/1601); rejects when the registry cannot be read. */
  listEntityRegistry(): Promise<EntityRegistryRow[]>;
  /** t/1921: the organizations the inline marks scan the text for (names, aliases-free, short_name); rejects when they cannot be read. */
  listOrganizations(): Promise<Organization[]>;
  /** t/1783: the rejected entities whose name or alias matches `surfaces`, with each one's reason and day. Rejects when the list or a record cannot be read. */
  rejectedMatches(surfaces: readonly string[]): Promise<RejectedMatch[]>;
  /** The linked entity's name and type for the Terms section's grouping (t/1602); null when it does not resolve. Never throws. */
  entityInfo(ref: string): Promise<{ name: string; type: string } | null>;
}

const bridge: GlossaryBridge = {
  async loadDebateGlossary(debateId, opts) {
    const r = await api.loadDebateGlossary(debateId, opts);
    // `generated` is sent for a community debate only (the server's generated layer, admin replacements applied); own debates merge session.glossary.
    return { admin: r.glossary, version: r.version, generated: r.generated, cards: r.cards };
  },
  async saveDebateGlossary(debateId, glossary, baseVersion, opts) {
    // A community debate's admin file is saved through the community route (t/1563); an own debate passes no option.
    const r = await api.saveDebateGlossary(debateId, glossary, baseVersion, opts);
    return { newVersion: r.version, created: r.created, refused: r.refused };
  },
  searchLinkTargets: (req) => api.searchLinkTargets(req),
  getLinkCapabilities: () => api.getGlossaryLinkCapabilities(),
  draftGlossaryDefinition: (debateId, req) => api.draftGlossaryTerm({ debateId, ...req }),
  async findSimilarEntities(query) {
    const r = await api.findSimilarEntities(query);
    return r.candidates.map((c, i) => ({
      ref: c.ref, name: c.name, type: c.entity_type, description: c.description, score: c.score ?? (c.via === 'alias' ? 1 : 0),
      best: i === 0 && r.preselect,
    }));
  },
  async rejectedMatches(surfaces) {
    // The list rows carry no reason or day, so the few matches (usually none or one) are read in full and matched again.
    const first = rejectedNameMatches(surfaces, await api.listEntities());
    if (first.length === 0) return [];
    const details = await Promise.all(first.map(m => api.getEntity(m.entityId)));
    return rejectedNameMatches(surfaces, details.flatMap(d => (d.kind === 'entity' ? [d.record] : [])));
  },
  async listEntityRegistry() { return (await api.listEntities()) as EntityRegistryRow[]; },
  listOrganizations: () => api.listOrganizations(),
  async entityInfo(ref) {
    try {
      const d = await api.getEntity(ref);
      return d.kind === 'entity' ? { name: d.record.name, type: String(d.record.entity_type ?? '') } : null;
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-glossary', level: 'warn',
        message: `Entity ${ref} did not load; the Terms section lists it under Other entities by its term (WARN: fallback)`,
        error: { name: e.name, message: e.message, stack: e.stack },
      });
      return null;
    }
  },
  async entityName(ref) {
    try {
      const d = await api.getEntity(ref);
      return d.kind === 'entity' ? d.record.name : null;
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-glossary', level: 'warn',
        message: `Entity name for ${ref} did not load; the Terms list shows the ref instead (WARN: fallback)`,
        error: { name: e.name, message: e.message, stack: e.stack },
      });
      return null;
    }
  },
};

/** Always available now that the bridge methods exist; kept as a function so callers and tests have one seam. */
export function glossaryBridge(): GlossaryBridge | null { return bridge; }
