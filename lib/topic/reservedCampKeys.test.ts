// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/2206 (TL review of #7289): a camp key that equals a tool tab id would shadow the tool in placeOf, campTabs and activateTool, so the manifest
// refuses it. The list lives in schema.ts; this file checks that the manifest refuses every entry, that no real camp is refused, and that the list
// still holds every tool and tab id the renderer declares (so a new tool cannot be added without reserving its id).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, CAMP_KEY, RESERVED_CAMP_KEYS, TOOL_TAB_IDS, parseTopicManifest, parseTopicManifestResult } from './index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(HERE, '..', '..', 'taxonomy-editor', 'src', 'renderer');

const withKey = (key: string) => {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as { camps: { key: string }[]; compat?: unknown };
  delete m.compat; // the AI compat entry names the AI camp keys, which this test replaces
  m.camps[0].key = key;
  return m;
};

/** The string literals of `export type <name> = 'a' | 'b' | ...;` in a renderer source file. */
function unionOf(file: string, name: string): string[] {
  const text = fs.readFileSync(path.join(RENDERER, file), 'utf8');
  const m = new RegExp(`export type ${name} = ([^;]+);`).exec(text);
  if (!m) throw new Error(`export type ${name} not found in ${file}`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

describe('tool tab ids are reserved camp keys (t/2206)', () => {
  it('the reserved list is the platform words plus every tool tab id, with no duplicate', () => {
    expect([...RESERVED_CAMP_KEYS]).toEqual(['situations', 'user', ...TOOL_TAB_IDS]);
    expect(new Set(RESERVED_CAMP_KEYS).size).toBe(RESERVED_CAMP_KEYS.length);
  });

  it.each(RESERVED_CAMP_KEYS)('a camp keyed "%s" is refused loudly: camp_key_reserved, at camps[0].key, as an ActionableError', (key) => {
    expect(CAMP_KEY.test(key), 'a reserved word must be a possible camp key, or reserving it would be pointless').toBe(true);
    const r = parseTopicManifestResult(withKey(key));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]).toMatchObject({ code: 'camp_key_reserved', path: 'camps[0].key' });
    expect(() => parseTopicManifest(withKey(key), 'topic.json')).toThrow(ActionableError);
    try { parseTopicManifest(withKey(key), 'topic.json'); } catch (e) { expect((e as ActionableError).code).toBe('camp_key_reserved'); }
  });

  it('a key that only contains a tool id is not reserved (debater, chat_x, my_debate)', () => {
    for (const key of ['debater', 'chat_x', 'my_debate', 'taxonomist', 'opedsx']) expect(parseTopicManifestResult(withKey(key)).ok, key).toBe(true);
  });

  it('the AI pack\'s own camp keys are none of them reserved', () => {
    for (const key of BUILTIN_AI_CONTEXT.campKeys) expect(RESERVED_CAMP_KEYS, key).not.toContain(key);
  });

  it('every ToolId and TabId the renderer declares is reserved, unless it is one of the built-in AI camps or cannot be a camp key (a hyphen)', () => {
    const ids = [...unionOf(path.join('navigation', 'toolMemory.ts'), 'ToolId'), ...unionOf(path.join('types', 'taxonomy.ts'), 'TabId')];
    expect(ids.length).toBeGreaterThan(10);
    const camps = new Set<string>(BUILTIN_AI_CONTEXT.campKeys);
    for (const id of ids) {
      if (camps.has(id) || !CAMP_KEY.test(id)) continue;
      expect(RESERVED_CAMP_KEYS, `tab or tool id "${id}" can be a camp key and is not reserved`).toContain(id);
    }
  });

  it('every id in TOOL_TAB_IDS is still a renderer tool or tab id, so the list does not collect dead words', () => {
    const ids = new Set([...unionOf(path.join('navigation', 'toolMemory.ts'), 'ToolId'), ...unionOf(path.join('types', 'taxonomy.ts'), 'TabId')]);
    for (const id of TOOL_TAB_IDS) expect(ids.has(id), id).toBe(true);
  });
});
