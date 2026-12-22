// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/2819: the pure resolver and its Node adapter read the active pack, never another topic's personas.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, parseTopicManifest, type TopicContext } from '../topic/index.js';
import { resolvePersonaDocuments, type PersonaReader } from './personaResolver.js';
import { resolvePackPersonas } from './personaResolverNode.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKS = path.join(HERE, '..', 'topic', '__fixtures__', 'two-pack');
const SOULS = path.join(HERE, 'soul-docs');
const contextOf = (dir: string): TopicContext => {
  const root = path.join(PACKS, dir);
  return createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(root, 'topic.json'), 'utf8')), dir), { packRoot: root });
};
const packRead: PersonaReader = file => fs.readFileSync(file.path, 'utf8');
const legacyRead: PersonaReader = file => fs.readFileSync(path.join(SOULS, file.variantId === null ? `${file.campKey}.soul.json` : `${file.campKey}.${file.variantId}.soul.json`), 'utf8');

describe('pack persona resolution (t/2819)', () => {
  it('refuses a page context before asking it for pack files', () => {
    const page = { ...BUILTIN_AI_CONTEXT, hasPackLayout: false } as TopicContext;
    expect(() => resolvePersonaDocuments(page, packRead)).toThrowError(expect.objectContaining({ code: 'persona_pack_layout_required' }));
  });

  it.each(['pack-a', 'pack-b'])('%s seats only its own personas, deriving legacy colour from its manifest', dir => {
    const ctx = contextOf(dir);
    const first = resolvePackPersonas(ctx);
    const second = resolvePackPersonas(ctx);
    expect(Object.keys(first.defaults)).toEqual(ctx.campKeys);
    expect(first.source).toBe('pack');
    expect(first.normalizedFiles).toHaveLength(3);
    expect(first.variants).toEqual({});
    for (const [key, soul] of Object.entries(first.defaults)) {
      expect(soul.pov).toBe(key);
      expect(soul.label).toBe(ctx.campByKey(key)!.label);
      expect(soul.color).toBe(`var(${ctx.campByKey(key)!.cssVar})`);
      expect(second.defaults[key]).not.toBe(soul);
    }
  });

  it('two packs interleaved cannot see each other\'s camp or persona', () => {
    const a = resolvePackPersonas(contextOf('pack-a'));
    const b = resolvePackPersonas(contextOf('pack-b'));
    expect(a.defaults.builder).toBeDefined();
    expect(a.defaults.grower).toBeUndefined();
    expect(b.defaults.grower).toBeDefined();
    expect(b.defaults.builder).toBeUndefined();
    expect(a.defaults.builder).not.toBe(b.defaults.grower);
  });

  it('the built-in topic atomically falls back once on absent pack files and seats manifest variants', () => {
    const warn = vi.fn();
    const r = resolvePackPersonas(BUILTIN_AI_CONTEXT, warn);
    expect(r.source).toBe('builtin-ai-fallback');
    expect(Object.keys(r.defaults)).toEqual(BUILTIN_AI_CONTEXT.campKeys);
    expect(Object.keys(r.variants.skeptic)).toEqual(['critical', 'institutional']);
    expect(r.variants.skeptic.critical.label).toBe('Critical');
    expect(r.variants.skeptic.critical.pov).toBe('skeptic');
    expect(r.variants.skeptic.critical.tag).toBe('critical');
    expect(r.normalizedFiles).toHaveLength(5);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('PACK_CONTENT_FALLBACK kind=persona topic=ai-policy reason=absent');
  });

  it('byte-copied AI personas without color resolve identically to the code fallback', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-persona-pack-'));
    try {
      const ctx = createTopicContext(BUILTIN_AI_MANIFEST, { packRoot: root });
      for (const file of ctx.personaFiles()) {
        const doc = JSON.parse(legacyRead(file)) as Record<string, unknown>;
        delete doc.color;
        fs.mkdirSync(path.dirname(file.path), { recursive: true });
        fs.writeFileSync(file.path, JSON.stringify(doc));
      }
      const pack = resolvePackPersonas(ctx);
      const fallback = resolvePackPersonas(BUILTIN_AI_CONTEXT, () => undefined);
      expect(pack.source).toBe('pack');
      expect(pack.defaults).toEqual(fallback.defaults);
      expect(pack.variants).toEqual(fallback.variants);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('a non-AI missing persona refuses and never calls the AI fallback reader', () => {
    const fallbackRead = vi.fn(legacyRead);
    const warn = vi.fn();
    const read: PersonaReader = file => {
      if (file.campKey === 'builder') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return packRead(file);
    };
    expect(() => resolvePersonaDocuments(contextOf('pack-a'), read, { fallbackRead, warn })).toThrowError(expect.objectContaining({ code: 'persona_file_absent' }));
    expect(fallbackRead).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('the built-in unreadable fallback names unreadable and is atomic', () => {
    const warn = vi.fn();
    const read: PersonaReader = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
    const r = resolvePersonaDocuments(BUILTIN_AI_CONTEXT, read, { fallbackRead: legacyRead, warn });
    expect(r.source).toBe('builtin-ai-fallback');
    expect(r.normalizedFiles).toHaveLength(5);
    expect(warn).toHaveBeenCalledWith('PACK_CONTENT_FALLBACK kind=persona topic=ai-policy reason=unreadable');
  });

  it('invalid JSON and camp/variant identity errors never select the fallback', () => {
    const warn = vi.fn();
    const fallbackRead = vi.fn(legacyRead);
    const invalid: PersonaReader = file => file.variantId === null ? '{not json' : legacyRead(file);
    expect(() => resolvePersonaDocuments(BUILTIN_AI_CONTEXT, invalid, { fallbackRead, warn })).toThrowError(expect.objectContaining({ code: 'persona_file_invalid' }));
    const mismatch: PersonaReader = file => file.campKey === 'skeptic' && file.variantId === 'critical'
      ? JSON.stringify({ ...JSON.parse(legacyRead(file)), pov: 'safetyist' }) : legacyRead(file);
    expect(() => resolvePersonaDocuments(BUILTIN_AI_CONTEXT, mismatch, { fallbackRead, warn })).toThrowError(expect.objectContaining({ code: 'persona_camp_mismatch' }));
    expect(fallbackRead).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('the manifest variant label wins over the soul label', () => {
    const read: PersonaReader = file => file.campKey === 'skeptic' && file.variantId === 'critical'
      ? JSON.stringify({ ...JSON.parse(legacyRead(file)), label: 'Untrusted soul label' }) : legacyRead(file);
    const r = resolvePersonaDocuments(BUILTIN_AI_CONTEXT, read);
    expect(r.variants.skeptic.critical.label).toBe('Critical');
  });
});
