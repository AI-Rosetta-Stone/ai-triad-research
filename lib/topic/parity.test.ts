// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Phase 1 exit proof (t/1964, t/1943): the AI manifest yields exactly what the code hard-codes today. Every assertion names the
 * constant it compares and the manifest field, so a failure says which one drifted (criterion 3).
 *
 * The manifests under test are the built-in default the loader falls back to, and the AI pack's own topic.json, committed byte
 * for byte as lib/topic/__fixtures__/ai-pack-topic-current.json (t/3476). The older ai-pack-topic.json (t/1962) stays for tests
 * that build other topics from it.
 *
 * Sources of the constants: lib/debate/types/synthesis.ts (AI_POVERS, POV_KEYS), lib/debate/nodeIdUtils.ts (POV_PREFIXES,
 * SITUATION_PREFIX), lib/electron-shared/povMeta.ts (POV_META), lib/debate/poverInfo.ts (the soul documents), and the file maps.
 * The file maps (POV_FILE_MAP in taxonomy-editor, and summary-viewer fileIO.ts) are module-private, so this test reads
 * their source text instead of importing them; it adds no import from those owners' folders.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AI_POVERS, POV_KEYS } from '../debate/types/synthesis.js';
import { POV_PREFIXES, SITUATION_PREFIX } from '../debate/nodeIdUtils.js';
import { POV_META } from '../electron-shared/povMeta.js';
import { POVER_INFO } from '../debate/poverInfo.js';
import { BUILTIN_AI_MANIFEST, createTopicContext, parseTopicManifest, type TopicManifest } from './index.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf-8');

/** The `POV_FILE_MAP` object literal of a source file as { key: fileName }, or an error naming the file. */
function fileMapOf(rel: string): Record<string, string> {
  const src = read(rel);
  const block = /const POV_FILE_MAP[^=]*=\s*\{([^}]*)\}/.exec(src);
  if (!block) throw new Error(`POV_FILE_MAP not found in ${rel}`);
  const map: Record<string, string> = {};
  for (const m of block[1].matchAll(/^\s*'?([a-z_]+)'?\s*:\s*'([^']+)'/gm)) map[m[1]] = m[2];
  return map;
}

/**
 * How a source file gets its taxonomy file names (t/1972 and every later slice that removes a hard-coded map):
 *  - 'map': it still declares `const POV_FILE_MAP = { ... }`, compared with the manifest below;
 *  - 'context': the map is gone and the file reads `taxonomyFile` from a TopicContext (it imports the type and names the field),
 *    so parity holds by construction; summary-viewer/src/main/topicSwap.test.ts and the owner's tests pin the reading;
 *  - 'neither': the map is gone and nothing reads the context either: a real gap, reported as a failure, never a pass.
 */
export function fileMapKind(src: string): 'map' | 'context' | 'neither' {
  if (/const POV_FILE_MAP[^=]*=\s*\{/.test(src)) return 'map';
  return /\bTopicContext\b/.test(src) && /\btaxonomyFile\b/.test(src) ? 'context' : 'neither';
}

const AI_PACK_MANIFEST = parseTopicManifest(JSON.parse(read('lib/topic/__fixtures__/ai-pack-topic-current.json')), 'ai-pack-topic-current.json');
const MANIFESTS: [string, Readonly<TopicManifest>][] = [
  ['BUILTIN_AI_MANIFEST (the loader fallback)', BUILTIN_AI_MANIFEST],
  ['the AI pack topic.json (t/3476, sha256 1a1d9883)', AI_PACK_MANIFEST],
];

// t/2055: the same checks on a topic.json at a given path, for a scheduled job on the production file:
//   AI_TRIAD_TOPIC_PARITY_PATH=<path to topic.json> npx vitest run --root .. lib/topic/parity.test.ts
// When the variable is set the path MUST exist and parse: a missing or invalid file fails, it never skips.
const LIVE_PATH = process.env.AI_TRIAD_TOPIC_PARITY_PATH;
let liveError: string | null = null;
if (LIVE_PATH !== undefined) {
  try {
    if (LIVE_PATH.trim() === '' || !fs.existsSync(LIVE_PATH)) throw new Error(`no file at ${JSON.stringify(LIVE_PATH)}`);
    MANIFESTS.push([`the topic.json at ${LIVE_PATH}`, parseTopicManifest(JSON.parse(fs.readFileSync(LIVE_PATH, 'utf-8')), LIVE_PATH)]);
  } catch (err) {
    liveError = err instanceof Error ? err.message : String(err);
  }
}

describe('the topic.json named by AI_TRIAD_TOPIC_PARITY_PATH (t/2055)', () => {
  it('is readable and valid when the variable is set', () => {
    expect(liveError, `AI_TRIAD_TOPIC_PARITY_PATH is set but its manifest cannot be checked: ${liveError}`).toBeNull();
  });
});

/** Fields the AI pack may differ from the built-in on: its licence (D-135) is CC-BY-4.0, the built-in stands for a pack with no manifest; the palette slots and the compat entry reached the pack file with t/2752. */
const ALLOWED_DIFFERENCES = [
  'license', 'camps[0].slot', 'camps[1].slot', 'camps[2].slot', 'compat',
  // t/3476 (D-265): the pack names its own wording and home-page files; the built-in's words are in code, so it names none.
  'topic.framing.examples', 'topic.intro',
  // t/3965: until the AI data's topic.json carries the reader lines, then remove these (and update the fixture).
  'camps[0].wants', 'camps[1].wants', 'camps[2].wants',
];

/** Every leaf path where two parsed manifests differ, with both values (arrays by index, objects by key). */
function manifestDifferences(a: unknown, b: unknown, at = ''): { path: string; a: unknown; b: unknown }[] {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
  if (isObj(a) && isObj(b) && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((k) => manifestDifferences(a[k], b[k], at === '' ? k : `${at}${Array.isArray(a) ? `[${k}]` : `.${k}`}`));
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [{ path: at, a, b }];
}
const parsedBuiltin = parseTopicManifest(structuredClone(BUILTIN_AI_MANIFEST), 'BUILTIN_AI_MANIFEST');

/** The differences the allow-list does not cover. */
function unexpectedDifferences(manifest: unknown): { path: string; a: unknown; b: unknown }[] {
  return manifestDifferences(manifest, parsedBuiltin).filter((d) => !ALLOWED_DIFFERENCES.includes(d.path)
    // t/3186 (D-143) turns the unsourced-point mark on for the AI pack; only that value is allowed.
    && !(d.path === 'modules.unsourcedMark' && JSON.stringify(d.a) === '{"visibility":"everywhere"}'));
}

describe.each(MANIFESTS)('parity: %s', (_label, manifest) => {
  it('equals the built-in manifest except for the allow-list (fields no code constant pins: roles, issue, subtopics, framing, module switches...)', () => {
    const diffs = unexpectedDifferences(parseTopicManifest(structuredClone(manifest), 'manifest'));
    expect(diffs.map((d) => `${d.path}: manifest ${JSON.stringify(d.a)} vs built-in ${JSON.stringify(d.b)}`), 'the manifest differs from BUILTIN_AI_MANIFEST').toEqual([]);
  });

  const ctx = createTopicContext(manifest as TopicManifest, { packRoot: '/pack' });
  const same = (constant: string, field: string, actual: unknown, expected: unknown): void => {
    expect(actual, `${constant} differs from manifest ${field}`).toEqual(expected);
  };

  it('camp keys, in order: AI_POVERS and POV_KEYS vs camps[].key', () => {
    same('AI_POVERS (lib/debate/types/synthesis.ts)', 'camps[].key', [...AI_POVERS], [...ctx.campKeys]);
    same('POV_KEYS (lib/debate/types/synthesis.ts)', 'camps[].key', [...POV_KEYS], [...ctx.campKeys]);
  });

  it('node id prefixes: POV_PREFIXES (lib/debate/nodeIdUtils.ts) vs camps[].prefix', () => {
    same('POV_PREFIXES', 'camps[].prefix and key', POV_PREFIXES, Object.fromEntries(ctx.camps.map((c) => [c.nodePrefix, c.key])));
    same('SITUATION_PREFIX', 'situations.prefix', SITUATION_PREFIX, `${manifest.situations.prefix}-`);
  });

  it('POV_META (lib/electron-shared/povMeta.ts): label, shortLabel, colour, css variable and prefix', () => {
    for (const c of ctx.camps) {
      const meta = (POV_META as Record<string, typeof POV_META.accelerationist>)[c.key];
      expect(meta, `POV_META has no entry for camp ${c.key}`).toBeDefined();
      same(`POV_META.${c.key}.label`, `camps[${c.key}].label`, meta.label, c.label);
      same(`POV_META.${c.key}.shortLabel`, `camps[${c.key}].shortLabel`, meta.shortLabel, c.shortLabel);
      same(`POV_META.${c.key}.color`, `camps[${c.key}].color`, meta.color, c.color);
      same(`POV_META.${c.key}.cssVar`, `camps[${c.key}] cssVar (derived)`, meta.cssVar, c.cssVar);
      same(`POV_META.${c.key}.prefix`, `camps[${c.key}] nodePrefix (derived)`, meta.prefix, c.nodePrefix);
    }
  });

  it('the soul documents (POVER_INFO): speaker key, label, colour variable and persona file name', () => {
    for (const c of ctx.camps) {
      const soul = (POVER_INFO as Record<string, { pov: string; label: string; color: string; personality: string }>)[c.key];
      expect(soul, `POVER_INFO has no soul document for camp ${c.key}`).toBeDefined();
      same(`POVER_INFO.${c.key}.pov`, `camps[${c.key}].key`, soul.pov, c.key);
      same(`POVER_INFO.${c.key}.label`, `camps[${c.key}].label`, soul.label, c.label);
      same(`POVER_INFO.${c.key}.color`, `camps[${c.key}].cssVar`, soul.color, `var(${c.cssVar})`);
      same(`POVER_INFO.${c.key}.personality`, `camps[${c.key}].description`, soul.personality, c.description);
      same(`lib/debate/soul-docs/${c.key}.soul.json`, `camps[${c.key}].persona`, c.persona.split('/').pop(), `${c.key}.soul.json`);
    }
  });

  it('the persona variants (lib/debate/soul-docs/pov-tags.json): ids, labels, descriptions and soul document files', () => {
    const tags = JSON.parse(read('lib/debate/soul-docs/pov-tags.json')) as { povs: Record<string, { id: string; label: string; soul_doc: string; description: string }[]> };
    for (const c of ctx.camps) {
      const expected = tags.povs[c.key] ?? [];
      same(`pov-tags.json povs.${c.key}`, `camps[${c.key}].variants`, c.variants.map((v) => ({ id: v.id, label: v.label, description: v.description, file: v.persona.split('/').pop() })),
        expected.map((t) => ({ id: t.id, label: t.label, description: t.description, file: `${t.soul_doc}.soul.json` })));
    }
    for (const key of Object.keys(tags.povs)) expect(ctx.campByKey(key), `pov-tags.json names camp ${key}, which the manifest does not declare`).toBeDefined();
  });

  it.each(['summary-viewer/src/main/fileIO.ts'])('POV_FILE_MAP in %s vs camps[].taxonomyFile and situations.file', (rel) => {
    const kind = fileMapKind(read(rel));
    expect(kind, `${rel} declares no POV_FILE_MAP and does not read taxonomyFile from a TopicContext either`).not.toBe('neither');
    if (kind === 'context') return;
    const map = fileMapOf(rel);
    same(`POV_FILE_MAP (${rel})`, 'camps[].taxonomyFile and situations.file', map,
      { ...Object.fromEntries(ctx.camps.map((c) => [c.key, c.taxonomyFile])), situations: manifest.situations.file });
  });

  it('lib/debate/taxonomyLoader.ts reads each camp file by the manifest file name', () => {
    const src = read('lib/debate/taxonomyLoader.ts');
    // Once the loader reads camps[].taxonomyFile from a TopicContext the literals are gone on purpose (t/2063, t/1967 B3);
    // lib/debate/taxonomyLoaderContext.test.ts pins the reading with a two-camp topic. Anything else must still name each file.
    if (fileMapKind(src) === 'context') return;
    for (const c of ctx.camps) expect(src, `taxonomyLoader.ts does not read ${c.taxonomyFile} (manifest camps[${c.key}].taxonomyFile)`).toContain(`'${c.taxonomyFile}'`);
  });
  // 'every file the manifest names under the taxonomy directory exists in the AI data repository': parity.aipack.test.ts (needs the data; t/2803).
});

describe('the parity test itself bites', () => {
  it('fileMapKind tells a declared map, a context read and neither apart', () => {
    const lines = (...l: string[]): string => l.join('\n');
    expect(fileMapKind(lines("const POV_FILE_MAP: Record<string, string> = {", "  skeptic: 'a.json',", '};'))).toBe('map');
    expect(fileMapKind(lines("import type { TopicContext } from '../topic/index.js';", 'const f = (t: TopicContext, k: string) => t.campByKey(k)?.taxonomyFile;'))).toBe('context');
    expect(fileMapKind('const x = 1; // no map, no context')).toBe('neither');
    expect(fileMapKind("const taxonomyFile = 'a.json';")).toBe('neither'); // the field name alone, without a context type
    expect(fileMapKind("import type { TopicContext } from 'x';")).toBe('neither'); // the type alone, without the field
    expect(fileMapKind(lines("import type { TopicContext } from 'x';", "const POV_FILE_MAP = { a: 'b' };", 't.taxonomyFile'))).toBe('map'); // a declared map is always compared
  });
  it('the built-in comparison reports a changed role, a flipped module switch and another topic.id by path and both values', () => {
    const bent = structuredClone(parsedBuiltin) as TopicManifest;
    bent.camps[0].role = `${bent.camps[0].role} (edited)`;
    bent.modules.policyActions.enabled = !bent.modules.policyActions.enabled;
    bent.topic.id = 'other-topic' as TopicManifest['topic']['id'];
    const paths = manifestDifferences(bent, parsedBuiltin).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['camps[0].role', 'modules.policyActions.enabled', 'topic.id']));
    expect(manifestDifferences(parsedBuiltin, structuredClone(parsedBuiltin))).toEqual([]);
  });
  it('the allow-list lets the unsourced mark through only as `everywhere`, and hides no changed role', () => {
    const bent = structuredClone(AI_PACK_MANIFEST) as TopicManifest;
    const marked = (visibility: 'desktop' | 'everywhere'): string[] => {
      bent.modules.unsourcedMark = { visibility };
      return unexpectedDifferences(bent).map((d) => d.path);
    };
    expect(marked('everywhere')).toEqual([]);
    expect(marked('desktop')).toEqual(['modules.unsourcedMark']);
    bent.camps[0].role = `${bent.camps[0].role} (edited)`;
    expect(marked('everywhere')).toEqual(['camps[0].role']);
  });
  it('a manifest with a changed colour is reported against the constant', () => {
    const bent = structuredClone(BUILTIN_AI_MANIFEST) as TopicManifest;
    bent.camps[0].color = '#000000';
    const ctx = createTopicContext(bent, { packRoot: '/p' });
    expect(POV_META.accelerationist.color).not.toBe(ctx.camps[0].color);
  });
});
