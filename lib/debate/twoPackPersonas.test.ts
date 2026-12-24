// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: reads only the two fixture packs; BUILTIN_AI_CONTEXT is used for its names, to assert none of them appears (t/2803)

// @vitest-environment node
// t/2810 (phase 4 B, B5b): the personas half of the two-pack test (the rest is lib/topic/twoPack.test.ts). Two invented packs, one process.
// The engine's debate prompts read no pack wording SLOT yet, so the wording asserted in a prompt is the manifest's domain phrase.
// The mutant that must turn it red: resolved personas kept at module scope (resolveTopicPersonas returning the first set it ever built).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest, type TopicContext } from '../topic/browser.js';
import { openingStatementPrompt } from './prompts/turn.js';
import { resolveTopicPersonas, type TopicPersonas } from './topicRevision.js';
import type { PersonaReader } from './personaResolver.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack');

function contextOf(dir: string): TopicContext {
  const root = path.join(FIXTURES, dir);
  return createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(root, 'topic.json'), 'utf8')), dir), { packRoot: root });
}
const read: PersonaReader = file => fs.readFileSync(file.path, 'utf8');
const A = contextOf('pack-a');
const B = contextOf('pack-b');
const resolve = (ctx: TopicContext, reader: PersonaReader = read): TopicPersonas => resolveTopicPersonas(ctx, reader);

/** One opening statement, seated from the pack's resolved personas. */
function openingFor(ctx: TopicContext, personas: TopicPersonas): string {
  const [own, ...rest] = ctx.campKeys;
  const soul = personas.defaults[own];
  const souls = Object.fromEntries(rest.map(key => [key, personas.defaults[key]]));
  return openingStatementPrompt(soul.label, own, soul.personality, ctx.issue, '', '', true, undefined, undefined, undefined, undefined,
    undefined, undefined, soul, { camps: ctx, souls }, ctx.domainPhrase);
}

/** Every name a pack puts in front of a model: camp keys and labels, persona text, the domain phrase. */
function namesOf(ctx: TopicContext, personas: TopicPersonas): string[] {
  return [ctx.domainPhrase, ...ctx.camps.flatMap(c => [c.key, c.label, personas.defaults[c.key].voice!.disposition])];
}

/** Every object and array reachable from a value. */
function objectsIn(value: unknown, found = new Set<object>()): Set<object> {
  if (value !== null && typeof value === 'object') {
    found.add(value);
    for (const child of Object.values(value)) objectsIn(child, found);
  }
  return found;
}

describe('the personas of two packs in one process (t/2810)', () => {
  it('in both orders and interleaved, each resolver returns its own three personas and no persona key of the other pack', () => {
    for (const [own, other] of [[A, B], [B, A], [A, B], [A, B], [B, A]] as const) {
      const personas = resolve(own);
      expect(personas.source).toBe('pack');
      expect(Object.keys(personas.defaults)).toEqual([...own.campKeys]);
      expect(Object.keys(personas.defaults)).toHaveLength(3);
      for (const key of [...other.campKeys, ...BUILTIN_AI_CONTEXT.campKeys]) {
        expect(personas.defaults[key], key).toBeUndefined();
        expect(personas.variants[key], key).toBeUndefined();
      }
      for (const file of Object.keys(personas.provenance)) expect(JSON.stringify(personas.normalizedFiles)).toContain(file);
    }
  });

  it('a prompt rendered for each pack carries its persona text, camp labels and domain phrase, and nothing of the other pack or the AI topic', () => {
    const [pa, pb] = [resolve(A), resolve(B)];
    const aiNames = [BUILTIN_AI_CONTEXT.domainPhrase, ...BUILTIN_AI_CONTEXT.camps.flatMap(c => [c.key, c.label])];
    for (const [ctx, personas, other, otherPersonas] of [[A, pa, B, pb], [B, pb, A, pa], [A, pa, B, pb]] as const) {
      const prompt = openingFor(ctx, personas);
      const lower = prompt.toLowerCase();
      expect(prompt).toContain(ctx.domainPhrase);
      const voice = personas.defaults[ctx.campKeys[0]].voice!;
      for (const text of [voice.disposition, voice.style, voice.signature, voice.prose_style]) expect(prompt).toContain(text);
      for (const camp of ctx.camps) expect(prompt, camp.label).toContain(camp.label);
      for (const name of [...namesOf(other, otherPersonas), ...aiNames]) expect(lower, name).not.toContain(name.toLowerCase());
    }
  });

  it('each pack records a revision of its own, and changing one persona file changes only that pack\'s', () => {
    const before = { a: resolve(A).behaviourRevision, b: resolve(B).behaviourRevision, ai: resolve(BUILTIN_AI_CONTEXT, file =>
      fs.readFileSync(path.join(FIXTURES, '..', '..', '..', 'debate', 'soul-docs', file.variantId === null ? `${file.campKey}.soul.json` : `${file.campKey}.${file.variantId}.soul.json`), 'utf8')).behaviourRevision };
    expect(new Set(Object.values(before)).size).toBe(3);

    const edited: PersonaReader = file => file.campKey === A.campKeys[0]
      ? JSON.stringify({ ...JSON.parse(read(file)) as object, personality: 'An edited personality.' })
      : read(file);
    expect(resolve(A, edited).behaviourRevision).not.toBe(before.a);
    expect(resolve(B).behaviourRevision).toBe(before.b);
    expect(resolve(A).behaviourRevision).toBe(before.a);
  });

  it('no object is shared between the two packs\' personas, or between two resolutions of one pack', () => {
    const [first, second, other] = [objectsIn(resolve(A)), objectsIn(resolve(A)), objectsIn(resolve(B))];
    expect([...first].filter(o => other.has(o))).toEqual([]);
    expect([...first].filter(o => second.has(o))).toEqual([]);
  });
});
