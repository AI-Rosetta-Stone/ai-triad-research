// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1567 (Quality follow-up): the adapter hands the community option through to the bridge, and only that option.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { apiMock } = vi.hoisted(() => ({ apiMock: { saveDebateGlossary: vi.fn(), loadDebateGlossary: vi.fn(), getEntity: vi.fn(), listEntities: vi.fn() } }));
vi.mock('@bridge', () => ({ api: apiMock }));

import { glossaryBridge } from './glossaryBridge';

const glossary = { schema_version: 1, debate_id: 'd1', entries: [] } as never;

beforeEach(() => { apiMock.saveDebateGlossary.mockReset().mockResolvedValue({ version: 'v2' }); });

describe('glossaryBridge.saveDebateGlossary', () => {
  it('passes { community: true } through to api.saveDebateGlossary', async () => {
    const r = await glossaryBridge()!.saveDebateGlossary('d1', glossary, 'v1', { community: true });
    expect(apiMock.saveDebateGlossary).toHaveBeenCalledWith('d1', glossary, 'v1', { community: true });
    expect(r).toEqual({ newVersion: 'v2' });
  });
  it('passes no option for an own debate', async () => {
    await glossaryBridge()!.saveDebateGlossary('d1', glossary, 'v1');
    expect(apiMock.saveDebateGlossary).toHaveBeenCalledWith('d1', glossary, 'v1', undefined);
  });
});

describe('glossaryBridge.entityInfo (the Terms section groups by it)', () => {
  beforeEach(() => { apiMock.getEntity.mockReset(); });
  it('returns the entity name and its registry type', async () => {
    apiMock.getEntity.mockResolvedValue({ kind: 'entity', record: { name: 'METR', entity_type: 'institution' } });
    expect(await glossaryBridge()!.entityInfo('ent-1')).toEqual({ name: 'METR', type: 'institution' });
    expect(apiMock.getEntity).toHaveBeenCalledWith('ent-1');
  });
  it('is null for a ref that is not an entity (not_found, tombstone)', async () => {
    apiMock.getEntity.mockResolvedValue({ kind: 'not_found' });
    expect(await glossaryBridge()!.entityInfo('ent-2')).toBeNull();
  });
  it('is null, and does not throw, when the lookup fails', async () => {
    apiMock.getEntity.mockRejectedValue(new Error('network'));
    await expect(glossaryBridge()!.entityInfo('ent-3')).resolves.toBeNull();
  });
});
