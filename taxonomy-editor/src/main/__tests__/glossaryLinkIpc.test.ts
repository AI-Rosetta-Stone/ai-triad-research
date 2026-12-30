// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1884: the REAL IPC wiring (glossaryLinkIpc, which debateHandlers' handlers call) reads the flag through
// desktopLinkKindsEnabled(process.env) at every site: capabilities, search, save (validator and registry add) and the
// startup WARN. The contract test builds its own deps; this one goes through the factories main actually uses, so a
// call site that falls back to the server's off-by-default reader fails here.

import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { makeDataRoot, type TestRoot } from '../../../../lib/linkTargets/__fixtures__/dataRoot.js';

const h = vi.hoisted(() => ({ root: '', taxonomyDir: '', debates: '' }));
vi.mock('electron', () => ({ app: { getPath: vi.fn(() => h.root), getAppPath: () => process.cwd(), isPackaged: false } }));
vi.mock('../fileIO.js', () => ({
  getActiveTaxonomyDirPath: () => h.taxonomyDir,
  getDataRootPath: () => h.root,
  resolveDataPath: (sub: string) => (sub === 'debates' ? h.debates : path.join(h.root, sub)),
}));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeQueryEmbedding: vi.fn(async () => [1, 0, 0]) }));
vi.mock('../entityEmbeddingsIO.js', () => ({ readEntityEmbeddings: () => ({ vectors: {}, _src_hashes: {} }) }));
vi.mock('../debateIO.js', () => ({
  loadDebateSession: async () => ({ transcript: [{ id: 't', timestamp: 'x', type: 'opening', speaker: 'safetyist', content: 'c', taxonomy_refs: [] }] }),
}));

import { glossaryLinkCapabilities, saveGlossaryWithRegistry, searchLinkTargetsIpc, warnIfLinkKindsOff } from '../glossaryLinkIpc.js';

let t: TestRoot;
const record = vi.fn();
const KEY = 'GLOSSARY_LINK_KINDS';
const saved = process.env[KEY];

beforeEach(() => {
  t = makeDataRoot();
  h.root = t.root; h.taxonomyDir = t.taxonomyDir;
  h.debates = fs.mkdtempSync(path.join(t.root, 'debates-'));
  record.mockReset();
  setGlobalRecorder({ record } as unknown as FlightRecorder);
});
afterEach(() => {
  t.cleanup(); clearGlobalRecorder();
  if (saved === undefined) delete process.env[KEY]; else process.env[KEY] = saved;
});

const orgLinkGlossary = {
  schema_version: 1, debate_id: 'dbg-ipc',
  entries: [{ id: 'g-nist', term: 'NIST', aliases: [], kind: 'entity', link: { kind: 'organization', id: 'org-014' }, origin: 'admin', source_turns: [0], first_turn: 0, updated_at: '2026-12-10T12:00:00.000Z' }],
};

describe('glossaryLinkIpc reads GLOSSARY_LINK_KINDS through desktopLinkKindsEnabled(process.env) (t/1884)', () => {
  it('with the variable unset every IPC entry point treats term links as on', async () => {
    delete process.env[KEY];
    expect(glossaryLinkCapabilities().nonEntityLinks).toBe(true);
    const r = await searchLinkTargetsIpc({ term: 'NIST' });
    expect(r.groups.map((g) => g.kind)).toEqual(['entity', 'organization', 'vocabulary', 'lineage']);
    expect(r.preselect).toEqual({ kind: 'organization', id: 'org-014' });
    const saved1 = await saveGlossaryWithRegistry('dbg-ipc', orgLinkGlossary, '', undefined);
    expect(saved1.refused).toBeUndefined();
    expect(saved1.version).not.toBe('');
    expect(record.mock.calls.filter(([e]) => String(e.message).includes('GLOSSARY_LINK_KINDS is off'))).toHaveLength(0);
  });

  it("with '0' capabilities, search, save and the startup WARN all say off", async () => {
    process.env[KEY] = '0';
    expect(glossaryLinkCapabilities().nonEntityLinks).toBe(false);
    const r = await searchLinkTargetsIpc({ term: 'NIST' });
    expect(r.groups.map((g) => g.kind)).toEqual(['entity']);
    await expect(saveGlossaryWithRegistry('dbg-ipc', orgLinkGlossary, '', undefined)).rejects.toThrow(/link/);
    warnIfLinkKindsOff();
    expect(record.mock.calls.some(([e]) => e.level === 'warn' && String(e.message).includes('GLOSSARY_LINK_KINDS is off'))).toBe(true);
  });

  it('the registry add inside a save honours the same read: an organization add works unset and is refused with 0', async () => {
    const plain = { ...orgLinkGlossary, entries: [{ ...orgLinkGlossary.entries[0], kind: 'text', link: undefined, definition: 'A standards body.', term: 'Frontier Forum' }] };
    const add = { registryAdd: [{ entryId: 'g-nist', kind: 'organization' as const, fields: { type: 'think_tank' } }] };
    delete process.env[KEY];
    const ok = await saveGlossaryWithRegistry('dbg-ipc', plain, '', add);
    expect(ok.created?.[0].link).toMatchObject({ kind: 'organization' });
    fs.rmSync(h.debates, { recursive: true, force: true }); fs.mkdirSync(h.debates);
    process.env[KEY] = '0';
    await expect(saveGlossaryWithRegistry('dbg-ipc', { ...plain, entries: [{ ...plain.entries[0], term: 'Another Forum' }] }, '', add)).rejects.toThrow(/GLOSSARY_LINK_KINDS is off/);
  });
});

describe('no src/main file reads the flag with the server reader (t/1884)', () => {
  it('glossaryLinkKindsEnabled (off by default) is not imported anywhere in main', () => {
    const dir = path.join(__dirname, '..');
    const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf-8' }).filter((f) => /\.(ts|cts)$/.test(f) && !f.includes('__tests__'));
    const importsIt = (f: string): boolean => (fs.readFileSync(path.join(dir, f), 'utf-8').match(/^import\s[^;]*?from\s+'[^']+';/gm) ?? []).some((i) => /\bglossaryLinkKindsEnabled\b/.test(i));
    const offenders = files.filter(importsIt);
    expect(offenders).toEqual([]);
  });
});
