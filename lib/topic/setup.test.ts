// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// The setup files of a new topic (t/3148): their schemas, what kind of folder a pack is, the thresholds, and the committed JSON Schemas.

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_MANIFEST } from './builtinAi.js';
import { generateSetupJsonSchemas } from './jsonSchema.js';
import { parseTopicManifestResult } from './parse.js';
import type { TopicReader } from './reader.js';
import { CampProfileSchema, SETUP_FILES, SetupFlowSchema, SetupScopeSchema, SetupSubtopicsSchema, campProfilePath } from './setupSchema.js';
import { packFolderState, readSetupThresholds } from './setupState.js';
import { setupJsonSchemaPath } from './writeJsonSchema.js';

const AT = '2026-12-24T12:00:00Z';
const FLOW = {
  schemaVersion: 1,
  revision: 3,
  pending: { topicId: 'solar-power', issue: 'Should towns own their solar farms?', domainPhrase: 'town energy', policyActions: true },
  stages: {
    '1': { state: 'approved', approved: { by: 'A. Person', at: AT }, calls: 4, costUsd: 0.12 },
    '2': { state: 'in_progress', calls: 0, costUsd: 0, draft: { schemaVersion: 1, items: [] }, lastRun: { outcome: 'budget', message: 'Stopped at $5.', at: AT } },
  },
};

const files = (entries: Record<string, unknown>): TopicReader => ({
  readText: (p) => Promise.resolve(Object.hasOwn(entries, p) ? (typeof entries[p] === 'string' ? entries[p] as string : JSON.stringify(entries[p])) : null),
});
const collect = () => { const out: string[] = []; return { out, warn: (m: string) => { out.push(m); } }; };

describe('setup file schemas (t/3148)', () => {
  it('accepts a flow file, defaults flagged and keeps unknown fields', () => {
    const r = SetupFlowSchema.parse({ ...FLOW, later: 'kept' });
    expect(r.flagged).toEqual([]);
    expect((r as Record<string, unknown>).later).toBe('kept');
  });

  it.each([
    ['an email address as the approver', { ...FLOW, stages: { '1': { state: 'approved', approved: { by: 'a@b.example', at: AT }, calls: 0, costUsd: 0 } } }],
    ['an approved stage with no approval', { ...FLOW, stages: { '1': { state: 'approved', calls: 0, costUsd: 0 } } }],
    ['a draft with no version of its own', { ...FLOW, stages: { '2': { state: 'in_progress', calls: 0, costUsd: 0, draft: {} } } }],
    ['no revision', { schemaVersion: 1, stages: {} }],
  ])('refuses %s', (_name, flow) => {
    expect(SetupFlowSchema.safeParse(flow).success).toBe(false);
  });

  it('keeps a flagged kind it does not know', () => {
    const flagged = [{ kind: 'glossary', id: 'x', stage: '3', at: AT }];
    expect(SetupFlowSchema.parse({ ...FLOW, flagged }).flagged).toEqual(flagged);
  });

  it('refuses two sub-topics with one label or one id', () => {
    const one = { id: 'cost', label: 'Cost', description: 'What it costs.', tensions: [] };
    const parse = (second: object) => SetupSubtopicsSchema.safeParse({ schemaVersion: 1, subtopics: [one, { ...one, ...second }] }).success;
    expect(parse({ id: 'land', label: 'Land' })).toBe(true);
    expect(parse({ id: 'land', label: 'COST' })).toBe(false);
    expect(parse({ label: 'Land' })).toBe(false);
  });

  it('checks a scope and a camp profile, and builds a profile path only from a camp key', () => {
    expect(SetupScopeSchema.safeParse({ schemaVersion: 1, in: ['towns'], out: [], tensions: [] }).success).toBe(true);
    const profile = { schemaVersion: 1, key: 'builder', proponents: ['planners'], keyTexts: [{ title: 'A text', url: 'https://example.org/a' }] };
    expect(CampProfileSchema.safeParse(profile).success).toBe(true);
    expect(CampProfileSchema.safeParse({ ...profile, keyTexts: [{ title: 'A text', url: 'javascript:alert(1)' }] }).success).toBe(false);
    expect(campProfilePath('builder')).toBe('camps/builder.profile.json');
    expect(() => campProfilePath('../x')).toThrow();
  });

  it('takes named proponents when they are given, empty or missing, and refuses one too long or too many', () => {
    const profile = { schemaVersion: 1, key: 'builder', proponents: [], keyTexts: [] };
    const ok = (namedProponents?: string[]) => CampProfileSchema.safeParse({ ...profile, namedProponents }).success;
    expect([ok(['A Person', 'An Institute']), ok([]), ok(undefined)]).toEqual([true, true, true]);
    expect([ok(['n'.repeat(201)]), ok(Array.from({ length: 21 }, (_, i) => `p${i}`)), ok(['<b>'])]).toEqual([false, false, false]);
  });

  it('adds an optional unsourced-mark switch to the manifest; the built-in AI manifest has none', () => {
    const withMark = (visibility: string) => parseTopicManifestResult({ ...BUILTIN_AI_MANIFEST, modules: { ...BUILTIN_AI_MANIFEST.modules, unsourcedMark: { visibility } } });
    expect(withMark('everywhere').ok).toBe(true);
    expect(withMark('sometimes').ok).toBe(false);
    const parsed = parseTopicManifestResult(BUILTIN_AI_MANIFEST);
    expect(parsed.ok && parsed.manifest.modules.unsourcedMark).toBeUndefined();
  });
});

describe('packFolderState (t/3148#3, #4)', () => {
  const state = async (entries: Record<string, unknown>) => {
    const w = collect();
    return { kind: (await packFolderState(files(entries), w.warn)).kind, warned: w.out.length };
  };
  const approved3 = { ...FLOW, stages: { '3': { state: 'approved', approved: { by: 'A', at: AT }, calls: 0, costUsd: 0 } } };

  it.each([
    ['a flow file and no manifest', { [SETUP_FILES.flow]: FLOW }, 'in_setup', 0],
    ['a manifest and no flow file', { 'topic.json': BUILTIN_AI_MANIFEST }, 'pack', 0],
    ['a manifest and a flow file that stopped before stage 3 was marked', { 'topic.json': BUILTIN_AI_MANIFEST, [SETUP_FILES.flow]: FLOW }, 'pack', 0],
    ['a manifest and an unreadable flow file', { 'topic.json': BUILTIN_AI_MANIFEST, [SETUP_FILES.flow]: '{' }, 'pack', 1],
    ['an invalid manifest', { 'topic.json': {}, [SETUP_FILES.flow]: FLOW }, 'broken', 0],
    ['an unreadable flow file and no manifest', { [SETUP_FILES.flow]: '{' }, 'broken', 0],
    ['stage 3 approved and no manifest', { [SETUP_FILES.flow]: approved3 }, 'broken', 0],
    ['neither file', {}, 'not_a_pack', 0],
  ])('reads %s', async (_name, entries, kind, warned) => {
    expect(await state(entries)).toEqual({ kind, warned });
  });
});

describe('readSetupThresholds (t/3148)', () => {
  const defaults = { startingDocuments: 5, thinCell: 2 };

  it('lays the pack values over the defaults and warns for a name that is not a threshold', async () => {
    const w = collect();
    const got = await readSetupThresholds(files({ [SETUP_FILES.thresholds]: { schemaVersion: 1, thinCell: 3, thinCel: 9 } }), w.warn, defaults);
    expect(got).toEqual({ startingDocuments: 5, thinCell: 3 });
    expect(w.out).toEqual([expect.stringContaining('"thinCel"')]);
  });

  it('uses the defaults silently when there is no file, and with a warning when it cannot be read', async () => {
    const w = collect();
    expect(await readSetupThresholds(files({}), w.warn, defaults)).toEqual(defaults);
    expect(w.out).toHaveLength(0);
    expect(await readSetupThresholds(files({ [SETUP_FILES.thresholds]: '{' }), w.warn, defaults)).toEqual(defaults);
    expect(w.out).toHaveLength(1);
  });
});

describe('the committed setup JSON Schemas', () => {
  it.each(Object.entries(generateSetupJsonSchemas()))('%s matches the Zod schema', (name, schema) => {
    expect(JSON.parse(readFileSync(setupJsonSchemaPath(name), 'utf8'))).toEqual(JSON.parse(JSON.stringify(schema)));
  });
});
