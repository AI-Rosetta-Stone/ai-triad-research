// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1623 (t/1616 E): 'Open <item>' from a glossary reader card, by link kind. Entities open through the caller's own handler (the workspace's
// selection state); an organization opens in the Organizations tab (its store's select, after loading the list when needed). Vocabulary and
// lineage have no per-item selection in the app, so v1 opens their toolbar panel unfiltered, as BdiGroundingPanel does for vocabulary.
// Returns whether anything was opened.
import { useOrganizationStore } from '../hooks/useOrganizationStore';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import type { GlossaryLinkKind } from '../bridge/debateGlossaryTypes';

export interface OpenLinkTargetHandlers {
  /** Opens an entity (`ent-…`) the way the surrounding view does (its selection state). */
  onOpenEntity?: (ref: string) => void;
}

export async function openLinkTarget(link: { kind: GlossaryLinkKind; id: string }, handlers: OpenLinkTargetHandlers = {}): Promise<boolean> {
  switch (link.kind) {
    case 'entity':
      if (!handlers.onOpenEntity) return false;
      handlers.onOpenEntity(link.id);
      return true;
    case 'organization': {
      const orgs = useOrganizationStore.getState();
      if (!orgs.organizations.some((o) => o.id === link.id) && !orgs.loading) await orgs.fetchOrganizations();
      useOrganizationStore.getState().selectOrganization(link.id);
      useTaxonomyStore.getState().setActiveTab('organizations');
      return true;
    }
    case 'vocabulary':
      useTaxonomyStore.getState().setToolbarPanel('vocabulary');
      return true;
    case 'lineage':
      useTaxonomyStore.getState().setToolbarPanel('lineage');
      return true;
    default:
      return false;
  }
}
