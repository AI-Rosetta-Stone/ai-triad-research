// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2758: the AI topic's sign-in page and Home read the same words character for character; a fixture topic's hold no AI text.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT, checkIntro, createTopicContext, parseTopicManifest, readIntro } from '../topic/browser.js';
import { HOME_HERO_BODY, HOME_HERO_TITLE, HOME_HOW_IT_WORKS, HOME_PERSONAS, HOME_STARTER_CHIPS, INTRO_QUESTION, INTRO_VOICES } from './introCopy.js';
import { builtinAiIntroFields, resolveIntroCopy } from './introCopyFor.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const packDir = (p: string): string => path.join(HERE, '..', 'topic', '__fixtures__', 'two-pack', p);
const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const AI_WORDS = /\b(AI|accelerationist|safetyist|skeptic|Rosetta|Triad)\b/i;

function fixture(p: string, withIntro: boolean) {
  const manifest = parseTopicManifest(json(path.join(packDir(p), 'topic.json')), p);
  const intro = withIntro ? readIntro(json(path.join(packDir(p), 'wording', 'intro.json')), manifest.camps.map((c) => c.key)).fields : {};
  return createTopicContext(manifest, { packRoot: p, intro });
}

describe('resolveIntroCopy', () => {
  it('the built-in AI topic with no intro file reads today\'s copy character for character, and logs the fallback once', () => {
    const warns: string[] = [];
    const r = resolveIntroCopy(BUILTIN_AI_CONTEXT, (m) => warns.push(m));
    expect(r.source).toBe('builtin-ai-fallback');
    expect(r.fields.heroTitle).toBe(HOME_HERO_TITLE);
    expect(r.fields.heroBody).toBe(HOME_HERO_BODY);
    expect(r.fields.sampleQuestion).toBe(INTRO_QUESTION);
    expect(r.fields.steps).toEqual(HOME_HOW_IT_WORKS.map((s) => ({ title: s.title, text: s.text })));
    expect(r.fields.audiences).toEqual(HOME_PERSONAS.map((p) => ({ label: p.label, sentence: p.sentence, cta: p.cta })));
    expect(r.fields.starters).toEqual([...HOME_STARTER_CHIPS]);
    expect(r.fields.voices).toEqual(Object.fromEntries(INTRO_VOICES.map((v) => [v.pov, v.line])));
    expect(warns).toEqual([expect.stringContaining('PACK_CONTENT_FALLBACK kind=intro topic=ai-policy')]);
  });
  it('a topic with a pack intro file reads the pack, and the neutral wording fills only what it lacks', () => {
    const r = resolveIntroCopy(fixture('pack-a', true));
    expect(r.source).toBe('pack');
    expect(r.fields.heroTitle).toMatch(/tidal/);
    expect(r.fields.sampleQuestion).toBe('What should happen next?');
    expect(r.fields.steps?.[0].text).toBe('Pick a question about Tidal Power Policy.'.replace('Tidal Power Policy', fixture('pack-a', true).name));
    expect(r.fields.audiences).toBeUndefined();
  });
  it('a topic with no intro file gets the neutral page and none of the AI copy, whichever fixture it is', () => {
    for (const p of ['pack-a', 'pack-b']) {
      const ctx = fixture(p, false);
      const r = resolveIntroCopy(ctx);
      expect(r.source).toBe('neutral');
      expect(r.fields.heroTitle).toBe(ctx.name);
      expect(r.fields.sampleQuestion).toBeUndefined();
      expect(r.fields.voices).toBeUndefined();
      expect(r.fields.audiences).toBeUndefined();
      expect(JSON.stringify([r.fields, r.neutral])).not.toMatch(AI_WORDS);
    }
  });
});

describe('the AI copy fits the intro file (Platform Architect t/2758#4, before t/2752 writes the AI pack intro file)', () => {
  it('builtinAiIntroFields() passes the strict check against the AI camp keys: every limit and the plain-text rule hold for the words of today', () => {
    expect(checkIntro({ introFormat: 1, ...builtinAiIntroFields() }, BUILTIN_AI_CONTEXT.campKeys)).toEqual([]);
  });
  it('and a tolerant read keeps every field (nothing falls to the neutral wording)', () => {
    const read = readIntro({ introFormat: 1, ...builtinAiIntroFields() }, BUILTIN_AI_CONTEXT.campKeys);
    expect(read.warnings).toEqual([]);
    expect(Object.keys(read.fields).sort()).toEqual(Object.keys(builtinAiIntroFields()).sort());
  });
});
