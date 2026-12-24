// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2749: a topic's own personas are the ones seated; the built-in AI topic is unchanged; another topic never borrows an AI persona.

import { afterEach, describe, expect, it } from 'vitest';
import { resolvePoverInfo } from '@lib/debate/tagSoulRegistry';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { ActionableError } from '@lib/debate/errors';
import { bindDocumentPersonas, debaterKeys, resetDocumentPersonasForTests, topicPersona, type TopicPersonas } from './personas';
import { loadPersonas } from './loadPersonas';
import { seatSouls } from '../hooks/useDebateStore/shared/seatSouls';

const persona = (pov: string, label: string) => ({ ...resolvePoverInfo('accelerationist').soul, pov, label, personality: `${label} voice` });
const answer: TopicPersonas = {
  id: 'energy-policy',
  personas: {
    defaults: { grid: persona('grid', 'Grid Builder'), climate: persona('climate', 'Climate First') },
    variants: { grid: { nuclear: { ...persona('other', 'Nuclear'), tag: 'nuclear' } } },
    provenance: { 'personas/grid.json': { file: 'personas/grid.json', hash: 'h1' }, 'personas/grid.nuclear.json': { file: 'personas/grid.nuclear.json', hash: 'h2' } },
    source: 'pack',
    files: { grid: { default: 'personas/grid.json', variants: { nuclear: 'personas/grid.nuclear.json' } } },
  },
  behaviourRevision: 'abc123abc123',
  wording: {},
};
// Pack camp keys are not SpeakerId's AI keys; the app casts them the same way.
const grid = 'grid' as never;

afterEach(() => resetDocumentPersonasForTests());

describe('topic personas (t/2749)', () => {
  it('uses the bundled persona, unchanged, until a topic is bound', () => {
    expect(topicPersona('skeptic')).toEqual(resolvePoverInfo('skeptic'));
    expect(seatSouls(null, 'skeptic')).toEqual({ soul: resolvePoverInfo('skeptic').soul });
  });

  it('seats the topic\'s personas, with the file\'s provenance', () => {
    bindDocumentPersonas({ kind: 'topic', answer, campKeys: ['grid', 'climate'], isBuiltin: false });
    expect(debaterKeys()).toEqual(['grid', 'climate']);
    expect(topicPersona(grid)).toMatchObject({ soul: { label: 'Grid Builder' }, soulProvenance: { hash: 'h1' } });
    const tagged = topicPersona(grid, { tag: 'nuclear', mode: 'scope' });
    expect(tagged).toMatchObject({ soul: { label: 'Grid Builder', pov: 'grid', personality: 'Nuclear voice' }, soulProvenance: { hash: 'h2' } });
  });

  it('gives an untagged seat its opponents from the topic, never itself or an AI camp', () => {
    bindDocumentPersonas({ kind: 'topic', answer, campKeys: ['grid', 'climate'], isBuiltin: false });
    expect(Object.keys(seatSouls(null, grid).opponentSouls ?? {})).toEqual(['climate']);
  });

  it('refuses a variant the topic does not have', () => {
    bindDocumentPersonas({ kind: 'topic', answer, campKeys: ['grid', 'climate'], isBuiltin: false });
    expect(() => topicPersona(grid, { tag: 'coal', mode: 'scope' })).toThrow(/Tag soul not found in registry/);
  });

  it('another topic whose personas failed throws on read, with the host\'s code', async () => {
    const bound = await loadPersonas('energy-policy', ['grid'], async () => { throw new ActionableError({ goal: 'g', problem: 'the persona file is absent', location: 'x', nextSteps: ['y'], code: 'persona_file_absent' }); });
    bindDocumentPersonas(bound);
    expect(() => topicPersona('skeptic')).toThrow(/persona file is absent/);
  });

  it('the built-in AI topic falls back to the bundled personas when the load fails', async () => {
    expect(await loadPersonas(BUILTIN_AI_CONTEXT.id, BUILTIN_AI_CONTEXT.campKeys, async () => { throw new Error('404'); }, true)).toEqual({ kind: 'bundled' });
  });

  it('refuses an answer for another topic', async () => {
    const bound = await loadPersonas(BUILTIN_AI_CONTEXT.id, BUILTIN_AI_CONTEXT.campKeys, async () => answer, true);
    expect(bound).toEqual({ kind: 'bundled' });
  });
});
