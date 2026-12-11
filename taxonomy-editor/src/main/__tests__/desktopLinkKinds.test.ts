// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1884 (PI bug t/1883): the desktop's GLOSSARY_LINK_KINDS reader defaults ON (prod turned term links on, D-102),
// =0/false/off/no is the rollback switch, and the picker's search offers exactly the kinds a save accepts.

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { DebateGlossary, DebateGlossaryEntry } from '../../../../lib/debate/debateGlossary.js';
import type { TranscriptEntry } from '../../../../lib/debate/types.js';
import { makeDataRoot, type TestRoot } from '../../../../lib/linkTargets/__fixtures__/dataRoot.js';
import { desktopLinkKindsEnabled } from '../desktopLinkKinds.js';
import { saveGlossary, type GlossarySaveDeps } from '../glossarySave.js';
import { linkSources } from '../linkRegistries.js';
import { runLinkTargetSearch, type LinkSearchDeps } from '../linkTargetSearch.js';

const DEBATE = 'dbg-t1884';
const NOW = '2026-12-10T12:00:00.000Z';
const entry = (over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-nist', term: 'NIST', aliases: [], kind: 'text', definition: 'A standards body.', origin: 'admin', source_turns: [0], first_turn: 0, updated_at: NOW, ...over,
});
const glossary = (...entries: DebateGlossaryEntry[]): DebateGlossary => ({ schema_version: 1, debate_id: DEBATE, entries });
const transcript = [{ id: 't', timestamp: NOW, type: 'opening', speaker: 'safetyist', content: 'c', taxonomy_refs: [] }] as unknown as TranscriptEntry[];

let t: TestRoot;
let debatesDir: string;
beforeEach(() => { t = makeDataRoot(); debatesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'linkkinds-')); });
afterEach(() => { t.cleanup(); fs.rmSync(debatesDir, { recursive: true, force: true }); });

const dirs = () => ({ taxonomyDir: t.taxonomyDir, dictionaryDir: t.dictionaryDir });
const saveDeps = (env: Record<string, string | undefined>): GlossarySaveDeps => ({ debatesDir, dirs: dirs(), dataRoot: t.root, env, warn: () => {}, now: NOW });
const searchDeps = (env: Record<string, string | undefined>): LinkSearchDeps => ({
  sources: linkSources(dirs()), embeddings: { vectors: {}, _src_hashes: {} }, embedQuery: async () => [1, 0, 0],
  digest: (b) => crypto.createHash('sha256').update(b).digest('hex'), nonEntityLinks: desktopLinkKindsEnabled(env),
});

describe('desktopLinkKindsEnabled (t/1884)', () => {
  it.each([undefined, '', '1', 'true', 'TRUE', 'yes', 'anything'])('is on for %j', (v) => {
    expect(desktopLinkKindsEnabled({ GLOSSARY_LINK_KINDS: v })).toBe(true);
  });
  it('is on when the variable is absent', () => { expect(desktopLinkKindsEnabled({})).toBe(true); });
  it.each(['0', 'false', 'FALSE', ' off ', 'No'])('is off for %j (the rollback switch)', (v) => {
    expect(desktopLinkKindsEnabled({ GLOSSARY_LINK_KINDS: v })).toBe(false);
  });
});

describe('the picker offers exactly what a save accepts (t/1884)', () => {
  const cases: [string, Record<string, string | undefined>][] = [['unset', {}], ["'1'", { GLOSSARY_LINK_KINDS: '1' }], ["'0'", { GLOSSARY_LINK_KINDS: '0' }]];

  it.each(cases)('env %s: every kind the search returns a row for is a kind saveGlossary accepts, and the reverse', async (_n, env) => {
    const on = desktopLinkKindsEnabled(env);
    const found = await runLinkTargetSearch({ term: 'National Institute of Standards and Technology', aliases: ['NIST'] }, searchDeps(env));
    const offered = found.groups.map((g) => g.kind).sort();
    expect(offered).toEqual(on ? ['entity', 'lineage', 'organization', 'vocabulary'] : ['entity']);

    const links = { entity: { kind: 'entity', id: 'ent-001' }, organization: { kind: 'organization', id: 'org-014' } } as const;
    for (const [kind, link] of Object.entries(links)) {
      const g = glossary(entry({ kind: 'entity', definition: undefined, link }));
      const accepted = await saveGlossary(DEBATE, transcript, g, '', undefined, saveDeps(env)).then(() => true, () => false);
      expect(accepted, `save of a ${kind} link, env ${JSON.stringify(env)}`).toBe(offered.includes(kind));
      fs.rmSync(debatesDir, { recursive: true, force: true }); fs.mkdirSync(debatesDir);
    }
  });

  it('NIST links to org-014 with the variable unset (the PI bug)', async () => {
    const found = await runLinkTargetSearch({ term: 'NIST' }, searchDeps({}));
    expect(found.preselect).toEqual({ kind: 'organization', id: 'org-014' });
    const saved = await saveGlossary(DEBATE, transcript, glossary(entry({ kind: 'entity', definition: undefined, link: { kind: 'organization', id: 'org-014' } })), '', undefined, saveDeps({}));
    expect(saved.refused).toBeUndefined();
  });

  it("with '0' an organization link is refused and the search offers only entities", async () => {
    const found = await runLinkTargetSearch({ term: 'NIST' }, searchDeps({ GLOSSARY_LINK_KINDS: '0' }));
    expect(found.groups.map((g) => g.kind)).toEqual(['entity']);
    expect(found.preselect).toBeUndefined();
    await expect(saveGlossary(DEBATE, transcript, glossary(entry({ kind: 'entity', definition: undefined, link: { kind: 'organization', id: 'org-014' } })), '', undefined, saveDeps({ GLOSSARY_LINK_KINDS: '0' }))).rejects.toThrow(/link/);
  });
});
