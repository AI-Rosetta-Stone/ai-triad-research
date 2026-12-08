// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1623: openLinkTarget dispatches by link kind.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  select: vi.fn(), fetchOrgs: vi.fn(), setActiveTab: vi.fn(), setToolbarPanel: vi.fn(),
  orgs: { value: [] as { id: string }[], loading: false },
}));
vi.mock('../hooks/useOrganizationStore', () => ({
  useOrganizationStore: { getState: () => ({ organizations: h.orgs.value, loading: h.orgs.loading, selectOrganization: h.select, fetchOrganizations: h.fetchOrgs }) },
}));
vi.mock('../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: { getState: () => ({ setActiveTab: h.setActiveTab, setToolbarPanel: h.setToolbarPanel }) },
}));

import { openLinkTarget } from './openLinkTarget';

beforeEach(() => { vi.clearAllMocks(); h.orgs.value = []; h.orgs.loading = false; });

describe('openLinkTarget', () => {
  it('an entity goes to the caller handler with its ref; with no handler nothing opens', async () => {
    const onOpenEntity = vi.fn();
    expect(await openLinkTarget({ kind: 'entity', id: 'ent-467' }, { onOpenEntity })).toBe(true);
    expect(onOpenEntity).toHaveBeenCalledWith('ent-467');
    expect(await openLinkTarget({ kind: 'entity', id: 'ent-467' })).toBe(false);
    expect(h.setActiveTab).not.toHaveBeenCalled();
  });

  it('an organization is selected and the Organizations tab opens; the list is loaded first only when the org is not in it', async () => {
    h.orgs.value = [{ id: 'org-014' }];
    await openLinkTarget({ kind: 'organization', id: 'org-014' });
    expect(h.fetchOrgs).not.toHaveBeenCalled();
    expect(h.select).toHaveBeenCalledWith('org-014');
    expect(h.setActiveTab).toHaveBeenCalledWith('organizations');
    h.orgs.value = [];
    await openLinkTarget({ kind: 'organization', id: 'org-014' });
    expect(h.fetchOrgs).toHaveBeenCalledTimes(1);
  });

  it('vocabulary and lineage open their toolbar panel (unfiltered in v1)', async () => {
    expect(await openLinkTarget({ kind: 'vocabulary', id: 'term:alignment' })).toBe(true);
    expect(h.setToolbarPanel).toHaveBeenLastCalledWith('vocabulary');
    expect(await openLinkTarget({ kind: 'lineage', id: 'Some Lineage Name' })).toBe(true);
    expect(h.setToolbarPanel).toHaveBeenLastCalledWith('lineage');
  });
});
