// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1622: the desktop glossary save and load with link kinds, end to end against Shared Lib's real writers on a
// throwaway data root: validate -> baseVersion -> the one registry add -> link existence -> stamped write,
// data-writes.jsonl, cards on load, the flag, and "a refusal changes nothing".

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';

import type { DebateGlossary, DebateGlossaryEntry } from '../../../../lib/debate/debateGlossary.js';
import type { TranscriptEntry } from '../../../../lib/debate/types.js';
import { addToRegistry } from '../../../../lib/linkTargets/index.js';
import { makeDataRoot, type TestRoot } from '../../../../lib/linkTargets/__fixtures__/dataRoot.js';
import { currentGlossaryVersion, glossaryFileName, loadGlossaryFile } from '../debateGlossaryIO.js';
import { linkCapabilities, loadGlossary, saveGlossary, type GlossarySaveDeps } from '../glossarySave.js';

const DEBATE = 'dbg-private-id-123';
const NOW = '2026-12-08T12:00:00.000Z';
const entry = (over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-frontier-forum', term: 'Frontier Forum', aliases: ['FF Group'], kind: 'text', definition: 'A forum of frontier labs.',
  origin: 'admin', source_turns: [1], first_turn: 1, updated_at: NOW, ...over,
});
const glossary = (...entries: DebateGlossaryEntry[]): DebateGlossary => ({ schema_version: 1, debate_id: DEBATE, entries });
const turn = (type: string, speaker: string) => ({ id: 't', timestamp: NOW, type, speaker, content: 'c', taxonomy_refs: [] }) as unknown as TranscriptEntry;
const transcript = [turn('opening', 'safetyist'), turn('statement', 'skeptic')];
const addEntity = { registryAdd: [{ entryId: 'g-frontier-forum', kind: 'entity' as const, fields: { entity_type: 'institution' } }] };

let t: TestRoot;
let debatesDir: string;
let warn: ReturnType<typeof vi.fn>;
const deps = (env: Record<string, string | undefined> = {}): GlossarySaveDeps => ({
  debatesDir, dirs: { taxonomyDir: t.taxonomyDir, dictionaryDir: t.dictionaryDir }, dataRoot: t.root, env, warn, now: NOW,
});
const registryBytes = () => [t.paths.entitiesFile, t.paths.organizationsFile, t.paths.coinageLogFile].map((f) => fs.readFileSync(f, 'utf-8'));
const writes = () => (fs.existsSync(path.join(t.root, 'data-writes.jsonl')) ? fs.readFileSync(path.join(t.root, 'data-writes.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : []);

beforeEach(() => {
  t = makeDataRoot();
  debatesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-save-'));
  warn = vi.fn();
});
afterEach(() => { t.cleanup(); fs.rmSync(debatesDir, { recursive: true, force: true }); });

describe('saveGlossary with registryAdd (t/1622)', () => {
  it('creates the entry live, links it, stamps and writes the glossary, and logs one data-writes line without text or the raw debate id', async () => {
    const saved = await saveGlossary(DEBATE, transcript, glossary(entry()), '', addEntity, deps());
    expect(saved.refused).toBeUndefined();
    const id = saved.created![0].link.id;
    const file = loadGlossaryFile(debatesDir, DEBATE).glossary.entries[0];
    expect(file).toMatchObject({ kind: 'entity', link: { kind: 'entity', id }, entity_ref: id, added_to_registry: 'entity', approved_by: 'desktop-admin' });
    expect(file.definition).toBeUndefined();
    expect(saved.version).toBe(currentGlossaryVersion(debatesDir, DEBATE));
    const lines = writes();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ op: 'create', kind: 'entity', id, glossary_entry_id: 'g-frontier-forum', allowed: true, actor: 'desktop-admin' });
    expect(lines[0].debate_ref).toMatch(/^[0-9a-f]{16}$/);
    const raw = fs.readFileSync(path.join(t.root, 'data-writes.jsonl'), 'utf-8');
    expect(raw).not.toContain(DEBATE);
    expect(raw).not.toContain('A forum of frontier labs');
  });

  it('a guard refusal returns it, writes no glossary file, no registry change and no log line', async () => {
    const before = registryBytes();
    const saved = await saveGlossary(DEBATE, transcript, glossary(entry({ term: 'NIST', aliases: [] })), '', addEntity, deps());
    expect(saved).toMatchObject({ version: '', refused: [{ reason: 'duplicate', existing: { id: 'org-014' } }] });
    expect(saved.created).toBeUndefined();
    expect(fs.existsSync(path.join(debatesDir, glossaryFileName(DEBATE)))).toBe(false);
    expect(registryBytes()).toEqual(before);
    expect(writes()).toHaveLength(0);
  });

  it('a stale baseVersion creates nothing in any registry', async () => {
    await saveGlossary(DEBATE, transcript, glossary(entry({ id: 'g-other', term: 'Other Thing' })), '', undefined, deps());
    const before = registryBytes();
    await expect(saveGlossary(DEBATE, transcript, glossary(entry()), 'stale-version', addEntity, deps())).rejects.toThrow(/changed since it was loaded/);
    expect(registryBytes()).toEqual(before);
    expect(writes()).toHaveLength(0);
  });

  it('a retry after a lost glossary write is idempotent: same registry id, no duplicate, no second audit line', async () => {
    // The previous attempt created the registry entry, but its glossary write never happened.
    const first = await addToRegistry('entity', t.paths, {
      term: 'Frontier Forum', aliases: ['FF Group'], definition: 'A forum of frontier labs.', origin: { debate_id: DEBATE, entry_id: 'g-frontier-forum' },
      actor: 'desktop-admin', fields: { entity_type: 'institution' },
    });
    if ('refused' in first) throw new Error('setup refused');
    const count = JSON.parse(t.read(t.paths.entitiesFile)).entities.length;
    const saved = await saveGlossary(DEBATE, transcript, glossary(entry()), '', addEntity, deps());
    expect(saved.created![0].link.id).toBe(first.id);
    expect(JSON.parse(t.read(t.paths.entitiesFile)).entities).toHaveLength(count);
    expect(writes()).toHaveLength(0); // the helper audits only an actual write; this call wrote none
  });

  it('refuses a registryAdd for a non-entity kind while the flag is off, with nothing written', async () => {
    const before = registryBytes();
    const org = { registryAdd: [{ entryId: 'g-frontier-forum', kind: 'organization' as const, fields: { type: 'think_tank' } }] };
    await expect(saveGlossary(DEBATE, transcript, glossary(entry()), '', org, deps({ GLOSSARY_LINK_KINDS: '0' }))).rejects.toThrow(/GLOSSARY_LINK_KINDS is off/);
    expect(registryBytes()).toEqual(before);
    const saved = await saveGlossary(DEBATE, transcript, glossary(entry()), '', org, deps({ GLOSSARY_LINK_KINDS: '1' }));
    expect(saved.created![0].link).toMatchObject({ kind: 'organization' });
  });

  it('refuses a non-entity link in the glossary while the flag is off, and accepts it when on and the item exists', async () => {
    const linked = glossary(entry({ kind: 'entity', definition: undefined, link: { kind: 'organization', id: 'org-014' } }));
    await expect(saveGlossary(DEBATE, transcript, linked, '', undefined, deps({ GLOSSARY_LINK_KINDS: '0' }))).rejects.toThrow(/link/);
    const saved = await saveGlossary(DEBATE, transcript, linked, '', undefined, deps({ GLOSSARY_LINK_KINDS: 'true' }));
    expect(saved.version).not.toBe('');
  });

  it('refuses a link that does not resolve (write-time existence check) and writes nothing', async () => {
    const dead = glossary(entry({ kind: 'entity', definition: undefined, link: { kind: 'organization', id: 'org-999' } }));
    await expect(saveGlossary(DEBATE, transcript, dead, '', undefined, deps({ GLOSSARY_LINK_KINDS: '1' }))).rejects.toThrow(/does not resolve/);
    expect(fs.existsSync(path.join(debatesDir, glossaryFileName(DEBATE)))).toBe(false);
    const gone = glossary(entry({ kind: 'entity', definition: undefined, entity_ref: 'ent-002', link: { kind: 'entity', id: 'ent-002' } }));
    await expect(saveGlossary(DEBATE, transcript, gone, '', undefined, deps())).rejects.toThrow(/does not resolve/); // ent-002 is only proposed
  });

  it('an old entity_ref entry still saves and loads, with a card', async () => {
    const old = glossary(entry({ kind: 'entity', definition: undefined, entity_ref: 'ent-001' }));
    await saveGlossary(DEBATE, transcript, old, '', undefined, deps());
    const loaded = loadGlossary(DEBATE, deps());
    expect(loaded.cards?.['g-frontier-forum']).toMatchObject({ kind: 'entity', id: 'ent-001', found: true, label: 'Apollo Project' });
  });
});

describe('registry-create failure paths (t/1646)', () => {
  it('a failed data-writes.jsonl append fails the create: the save throws and no registry entry remains (needs the lib rollback, #6379)', async () => {
    fs.mkdirSync(path.join(t.root, 'data-writes.jsonl')); // appending to a directory fails
    const before = registryBytes();
    await expect(saveGlossary(DEBATE, transcript, glossary(entry()), '', addEntity, deps())).rejects.toThrow();
    expect(registryBytes()).toEqual(before);
    expect(fs.existsSync(path.join(debatesDir, glossaryFileName(DEBATE)))).toBe(false);
  });

  it('a glossary write that fails after a create WARNs and logs an orphan line naming the id and contentHash, then rethrows', async () => {
    // The glossary's final rename fails, after the registry add succeeded.
    const rename = fs.renameSync;
    const failing = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith(glossaryFileName(DEBATE))) throw Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' });
      rename(from, to);
    });
    await expect(saveGlossary(DEBATE, transcript, glossary(entry()), '', addEntity, deps())).rejects.toThrow('EXDEV');
    failing.mockRestore();
    const lines = writes();
    const create = lines.find((l) => l.op === 'create');
    const orphan = lines.find((l) => l.event === 'orphan');
    expect(create).toBeDefined();
    expect(orphan).toMatchObject({ kind: 'entity', id: create!.id, glossary_entry_id: 'g-frontier-forum', contentHash: create!.contentHash, debate_ref: create!.debate_ref });
    expect(String(orphan!.contentHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(warn.mock.calls.some((c) => String(c[0]).includes(String(create!.id)) && String(c[0]).includes('orphaned'))).toBe(true);
    expect(fs.readFileSync(path.join(t.root, 'data-writes.jsonl'), 'utf-8')).not.toContain(DEBATE);
  });

  it('a save that fails before any create logs no orphan line', async () => {
    await expect(saveGlossary(DEBATE, transcript, glossary(entry({ link: { kind: 'organization', id: 'org-999' } } as never)), '', undefined, deps({ GLOSSARY_LINK_KINDS: '1' }))).rejects.toThrow();
    expect(writes()).toHaveLength(0);
  });
});

describe('loadGlossary cards (t/1622)', () => {
  it('returns a card for each resolvable link and none for a broken one, which WARNs naming the ref', async () => {
    await saveGlossary(DEBATE, transcript, glossary(
      entry({ id: 'g-nist', term: 'NIST Thing', kind: 'entity', definition: undefined, link: { kind: 'organization', id: 'org-014' } }),
      entry({ id: 'g-text', term: 'Plain Thing' }),
    ), '', undefined, deps({ GLOSSARY_LINK_KINDS: '1' }));
    const ok = loadGlossary(DEBATE, deps({ GLOSSARY_LINK_KINDS: '1' }));
    expect(Object.keys(ok.cards ?? {})).toEqual(['g-nist']);
    expect(ok.cards?.['g-nist']).toMatchObject({ kind: 'organization', label: 'National Institute of Standards and Technology', found: true });
    // org-014 disappears from the registry: the entry loads, its card is absent, and a WARN names the ref
    const orgs = JSON.parse(t.read(t.paths.organizationsFile));
    orgs.organizations = orgs.organizations.filter((o: { id: string }) => o.id !== 'org-014');
    fs.writeFileSync(t.paths.organizationsFile, JSON.stringify(orgs));
    const broken = loadGlossary(DEBATE, deps({ GLOSSARY_LINK_KINDS: '1' }));
    expect(broken.cards).toBeUndefined();
    expect(broken.glossary.entries).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('org-014'));
  });

  it('a registry that cannot be read is absent: its links have no card and the others still resolve', async () => {
    await saveGlossary(DEBATE, transcript, glossary(
      entry({ id: 'g-a', term: 'A Thing', kind: 'entity', definition: undefined, link: { kind: 'organization', id: 'org-014' } }),
      entry({ id: 'g-b', term: 'B Thing', kind: 'entity', definition: undefined, entity_ref: 'ent-001' }),
    ), '', undefined, deps({ GLOSSARY_LINK_KINDS: '1' }));
    fs.writeFileSync(t.paths.organizationsFile, '{ not json');
    const record = vi.fn();
    setGlobalRecorder({ record } as unknown as FlightRecorder);
    try {
      const loaded = loadGlossary(DEBATE, deps({ GLOSSARY_LINK_KINDS: '1' }));
      expect(Object.keys(loaded.cards ?? {})).toEqual(['g-b']);
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('organization registry could not be read') }));
    } finally {
      clearGlobalRecorder();
    }
  });

  it('returns no cards key for a glossary without links', () => {
    expect(loadGlossary(DEBATE, deps())).toEqual({ glossary: expect.objectContaining({ entries: [] }), version: '' });
  });
});

describe('linkCapabilities (t/1622)', () => {
  it('reports the flag and that registry add is available on desktop', () => {
    expect(linkCapabilities({})).toEqual({ nonEntityLinks: true, registryAdd: true }); // unset means on (t/1884)
    expect(linkCapabilities({ GLOSSARY_LINK_KINDS: '1' })).toEqual({ nonEntityLinks: true, registryAdd: true });
    expect(linkCapabilities({ GLOSSARY_LINK_KINDS: '0' })).toEqual({ nonEntityLinks: false, registryAdd: true });
    expect(linkCapabilities({ GLOSSARY_LINK_KINDS: ' False ' }).nonEntityLinks).toBe(false);
  });
});
