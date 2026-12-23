// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2821: what moves a topic's behaviour revision, and what does not.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTopicContext, parseTopicManifest, BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { topicBehaviourRevision, resolveTopicPersonas } from './topicRevision.js';
import { builtinPersonaReader, resolvePackPersonas, topicRevisionFor } from './personaResolverNode.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const manifest = () => JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8'));
const orchard = (raw = manifest(), wording?: Record<string, unknown>) =>
  createTopicContext(parseTopicManifest(raw, 'pack-b'), { packRoot: 'pack-b', wording });
const files = [{ packPath: 'personas/a.soul.json', canonicalJson: '{"pov":"grower"}' }];
const PLATFORM = '0123456789ab';
const rev = (ctx = orchard(), f = files, platform = PLATFORM) => topicBehaviourRevision(ctx, f, platform);

describe('topicBehaviourRevision', () => {
  it('is 12 hex, stable, and moves with the platform, a persona, or a prompt-facing manifest field', () => {
    expect(rev()).toMatch(/^[0-9a-f]{12}$/);
    expect(rev()).toBe(rev());
    expect(rev(orchard(), files, 'ffffffffffff')).not.toBe(rev());
    expect(rev(orchard(), [{ ...files[0], canonicalJson: '{}' }])).not.toBe(rev());
    const renamed = manifest(); renamed.camps[0].label = 'Planter';
    expect(rev(orchard(renamed))).not.toBe(rev());
  });
  it('ignores page-only manifest fields and page-copy slots, and hashes the engine\'s prompt slots', () => {
    const repainted = manifest(); repainted.camps[0].color = '#000000'; repainted.topic.summary = 'Another summary line';
    expect(rev(orchard(repainted))).toBe(rev());
    expect(rev(orchard(manifest(), { perspectiveProfiles: {} }))).toBe(rev());
    expect(rev(orchard(manifest(), { topicStructureExamples: 'An example.' }))).not.toBe(rev());
  });
  it('keeps a dirty platform state and an unknown platform', () => {
    expect(rev(orchard(), files, `${PLATFORM}+dirty`)).toBe(`${rev()}+dirty`);
    expect(rev(orchard(), files, 'unknown')).toBe('unknown');
  });
});

describe('the built-in AI topic (PA t/2821#2)', () => {
  it('a colourless pack copy of the personas gives the fallback\'s revision', () => {
    const fallback = resolvePackPersonas(BUILTIN_AI_CONTEXT, () => undefined);
    expect(fallback.source).toBe('builtin-ai-fallback');
    const colourless = resolveTopicPersonas(BUILTIN_AI_CONTEXT, file => {
      const { color: _color, ...rest } = JSON.parse(builtinPersonaReader(file));
      return JSON.stringify(rest);
    });
    expect(colourless.source).toBe('pack');
    expect(colourless.normalizedFiles).toEqual(fallback.normalizedFiles);
    expect(colourless.behaviourRevision).toBe(fallback.behaviourRevision);
  });
});

describe('topicRevisionFor', () => {
  it('refuses another topic\'s debate and a bare camp list', () => {
    expect(() => topicRevisionFor(BUILTIN_AI_CONTEXT, { id: 'd', topic_id: 'orchard-trade' })).toThrow(/orchard-trade/);
    const { id, camps, campKeys } = BUILTIN_AI_CONTEXT;
    expect(() => topicRevisionFor({ id, camps, campKeys }, { id: 'd' })).toThrow(/camp list/);
  });
});

describe('TopicPersonas.files (t/2749)', () => {
  it('names the pack path of every provenance entry', () => {
    const set = resolvePackPersonas(BUILTIN_AI_CONTEXT, () => undefined);
    const named = Object.values(set.files).flatMap(f => [f.default, ...Object.values(f.variants)]);
    expect(named.sort()).toEqual(Object.keys(set.provenance).sort());
  });
});
