// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1623 (t/1616 E): the desktop bridge forwards link-target search, capabilities and the registry-add save to the IPC (ElectronMain t/1622),
// after the same input checks as web, and hands the answers back untouched (created/refused/cards included).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './electron-bridge';
import type { DebateGlossary, RegistryAddRequest } from './debateGlossaryTypes';

const ipc = {
  searchLinkTargets: vi.fn(), getGlossaryLinkCapabilities: vi.fn(), saveDebateGlossary: vi.fn(), loadDebateGlossary: vi.fn(),
};
const glossary: DebateGlossary = { schema_version: 1, debate_id: 'd1', entries: [] };
const entityAdd = (entryId: string): RegistryAddRequest => ({ entryId, kind: 'entity', fields: { entity_type: 'institution' } });

beforeEach(() => { vi.clearAllMocks(); (window as unknown as { electronAPI: unknown }).electronAPI = ipc; });
afterEach(() => { delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

describe('electron bridge link targets', () => {
  it('searchLinkTargets sends the cleaned term, aliases and limit to the IPC and returns its answer as is', async () => {
    const answer = { groups: [{ kind: 'entity', rows: [] }], preselect: { kind: 'entity', id: 'ent-1' } };
    ipc.searchLinkTargets.mockResolvedValue(answer);
    expect(await api.searchLinkTargets({ term: '  NIST ', aliases: ['nist', 'N.I.S.T', ' '], limit: 4 })).toBe(answer);
    expect(ipc.searchLinkTargets).toHaveBeenCalledWith({ term: 'NIST', aliases: ['N.I.S.T'], limit: 4 });
  });

  it('an empty term is refused before the IPC, as a rejected promise with a code', async () => {
    await expect(api.searchLinkTargets({ term: ' ' })).rejects.toHaveProperty('code', 'link_search_term_invalid');
    expect(ipc.searchLinkTargets).not.toHaveBeenCalled();
  });

  it('capabilities come from the IPC untouched (desktop: registry-add true)', async () => {
    const caps = { nonEntityLinks: true, registryAdd: true };
    ipc.getGlossaryLinkCapabilities.mockResolvedValue(caps);
    expect(await api.getGlossaryLinkCapabilities()).toBe(caps);
  });

  it('a save forwards registryAdd as the fourth argument and returns created/refused untouched', async () => {
    const answer = { version: '2', created: [{ entryId: 'g-a', link: { kind: 'entity', id: 'ent-9' }, status: 'approved' }], refused: [] };
    ipc.saveDebateGlossary.mockResolvedValue(answer);
    const add = [entityAdd('g-a')];
    expect(await api.saveDebateGlossary('d1', glossary, '1', { registryAdd: add })).toBe(answer);
    expect(ipc.saveDebateGlossary).toHaveBeenCalledWith('d1', glossary, '1', { registryAdd: add });
  });

  it('a save without registryAdd sends no options (today\'s call), and a refusal answer is returned, not thrown', async () => {
    const refused = { version: '1', refused: [{ entryId: 'g-a', kind: 'entity', reason: 'duplicate', message: 'exists' }] };
    ipc.saveDebateGlossary.mockResolvedValue(refused);
    expect(await api.saveDebateGlossary('d1', glossary, '1')).toBe(refused);
    expect(ipc.saveDebateGlossary).toHaveBeenCalledWith('d1', glossary, '1', undefined);
  });

  it('two registry-adds in one save are refused before the IPC', async () => {
    await expect(api.saveDebateGlossary('d1', glossary, '1', { registryAdd: [entityAdd('g-a'), entityAdd('g-b')] })).rejects.toHaveProperty('code', 'registry_add_limit');
    expect(ipc.saveDebateGlossary).not.toHaveBeenCalled();
  });

  it('a load keeps the cards the IPC returns', async () => {
    const loaded = { glossary, version: 'v', cards: { 'g-a': { kind: 'organization', id: 'org-1', label: 'X', found: true } } };
    ipc.loadDebateGlossary.mockResolvedValue(loaded);
    expect((await api.loadDebateGlossary('d1')).cards).toEqual(loaded.cards);
  });
});
