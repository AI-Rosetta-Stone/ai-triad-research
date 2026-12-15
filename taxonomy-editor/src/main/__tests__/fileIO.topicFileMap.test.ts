// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1971 (phase 2 slice, t/1944): characterisation of the desktop taxonomy file map and the situations fallback in
// fileIO.ts. It pins OUTPUTS (which file each camp key reads and writes, which file 'situations' resolves to and when it
// falls back, the unknown-key error text), not the literal, so it passes before and after the file map moves to the topic
// context. Runs against a throwaway data root, like syntheticEmbeddingsWrite.test.ts.

import fs from 'fs';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/topicfilemap-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { root };
});
const tfs = guardedFs(H.root); // t/2240: every fixture write and delete is refused outside this test's temp root

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';
import { getActiveTaxonomyDirPath, readTaxonomyFileFor, resolveSituationsFilePathFor, writeTaxonomyFileFor } from '../fileIO.js';

// The slice-1 characterisation called readTaxonomyFile(pov) and friends, which were thin wrappers over the built-in AI context.
// The wrappers are gone (t/1971 slice 2); these local forms call the same code the wrappers did, so every assertion below is unchanged.
const readTaxonomyFile = (pov: string): unknown => readTaxonomyFileFor(BUILTIN_AI_CONTEXT, pov);
const writeTaxonomyFile = (pov: string, data: unknown): void => writeTaxonomyFileFor(BUILTIN_AI_CONTEXT, pov, data);
const resolveSituationsFilePath = (): string => resolveSituationsFilePathFor(BUILTIN_AI_CONTEXT);

let dir: string;
const put = (name: string, body: unknown): void => { tfs.mkdirSync(dir, { recursive: true }); tfs.writeFileSync(path.join(dir, name), JSON.stringify(body)); };

beforeEach(() => {
  dir = getActiveTaxonomyDirPath();
  tfs.rmSync(dir, { recursive: true, force: true });
});
afterAll(() => { tfs.rmSync(H.root, { recursive: true, force: true }); });

const CAMP_FILES: Record<string, string> = { accelerationist: 'accelerationist.json', safetyist: 'safetyist.json', skeptic: 'skeptic.json' };

describe('readTaxonomyFile / writeTaxonomyFile: one file per camp key (t/1971 characterisation)', () => {
  it.each(Object.entries(CAMP_FILES))('%s reads %s from the active taxonomy directory', (pov, file) => {
    put(file, { marker: pov });
    expect(readTaxonomyFile(pov)).toEqual({ marker: pov });
  });

  it.each(Object.entries(CAMP_FILES))('%s writes %s, pretty-printed with a trailing newline', (pov, file) => {
    tfs.mkdirSync(dir, { recursive: true });
    writeTaxonomyFile(pov, { marker: pov });
    expect(fs.readFileSync(path.join(dir, file), 'utf-8')).toBe(`${JSON.stringify({ marker: pov }, null, 2)}\n`);
    expect(fs.readdirSync(dir)).toEqual([file]);
  });

  it('an unknown key is refused with the same message, listing the keys in declared order', () => {
    const read = () => readTaxonomyFile('nope');
    expect(read).toThrow(/Unknown POV: "nope"/);
    try { read(); } catch (e) {
      const err = e as { problem?: string; nextSteps?: string[]; location?: string; goal?: string };
      expect(err.goal).toBe('Resolve taxonomy POV directory');
      expect(err.location).toBe('main/fileIO.ts → readTaxonomyFile');
      expect(err.nextSteps).toEqual([
        'Use one of the known POV keys: accelerationist, safetyist, skeptic, situations',
        'Check the renderer is passing the correct POV identifier',
      ]);
    }
    expect(() => writeTaxonomyFile('nope', {})).toThrow(/Unknown POV: "nope"/);
    try { writeTaxonomyFile('nope', {}); expect.unreachable(); } catch (e) {
      expect((e as { location?: string }).location).toBe('main/fileIO.ts → writeTaxonomyFile');
    }
  });
});

describe("an inherited Object property is not a camp key (t/2116, Security p/129#43)", () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])('%s is refused as an unknown POV on read and on write', (key) => {
    for (const fn of [() => readTaxonomyFile(key), () => writeTaxonomyFile(key, {})]) {
      try { fn(); expect.unreachable(); } catch (e) {
        expect((e as Error).name).toBe('ActionableError');
        expect((e as { problem: string }).problem).toBe(`Unknown POV: "${key}"`);
      }
    }
  });
});

describe('the situations file and its cross-cutting fallback (t/1971 characterisation)', () => {
  it('prefers situations.json when it exists', () => {
    put('situations.json', { which: 'situations' }); put('cross-cutting.json', { which: 'cross' });
    expect(resolveSituationsFilePath()).toBe(path.join(dir, 'situations.json'));
    expect(readTaxonomyFile('situations')).toEqual({ which: 'situations' });
  });

  it('falls back to cross-cutting.json when situations.json is absent, for read and write', () => {
    put('cross-cutting.json', { which: 'cross' });
    expect(resolveSituationsFilePath()).toBe(path.join(dir, 'cross-cutting.json'));
    expect(readTaxonomyFile('situations')).toEqual({ which: 'cross' });
    writeTaxonomyFile('situations', { which: 'rewritten' });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'cross-cutting.json'), 'utf-8'))).toEqual({ which: 'rewritten' });
    expect(fs.existsSync(path.join(dir, 'situations.json'))).toBe(false);
  });

  it('with neither file it resolves to cross-cutting.json (the read then fails on that path)', () => {
    tfs.mkdirSync(dir, { recursive: true });
    expect(resolveSituationsFilePath()).toBe(path.join(dir, 'cross-cutting.json'));
    expect(() => readTaxonomyFile('situations')).toThrow();
  });
});

// ── the context-swap proof (t/1971): the read is real, not the old literal ──
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../../../../lib/topic/index.js';
import { taxonomyFileMapOf } from '../taxonomyFileMap.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const swapped = createTopicContext({
  ...BUILTIN_AI_MANIFEST,
  camps: [
    { ...BUILTIN_AI_MANIFEST.camps[2], taxonomyFile: 'skeptic-v2.json' },
    { ...BUILTIN_AI_MANIFEST.camps[0], taxonomyFile: 'accel.json' },
    BUILTIN_AI_MANIFEST.camps[1],
  ],
  situations: { ...BUILTIN_AI_MANIFEST.situations, file: 'scenes.json', fallbackFile: 'misc.json' },
} as unknown as TopicManifest, { packRoot: '<test>' });

describe('the file map follows the topic context passed in (t/1971 context swap)', () => {
  it('reads and writes the camp file names of the context, not the built-in ones', () => {
    put('skeptic-v2.json', { marker: 'v2' });
    expect(readTaxonomyFileFor(swapped, 'skeptic')).toEqual({ marker: 'v2' });
    writeTaxonomyFileFor(swapped, 'accelerationist', { marker: 'accel' });
    expect(fs.readdirSync(dir).sort()).toEqual(['accel.json', 'skeptic-v2.json']);
  });

  it("resolves 'situations' and its fallback from the context's file names", () => {
    tfs.mkdirSync(dir, { recursive: true });
    expect(resolveSituationsFilePathFor(swapped)).toBe(path.join(dir, 'misc.json'));
    put('misc.json', {});
    put('scenes.json', {});
    expect(resolveSituationsFilePathFor(swapped)).toBe(path.join(dir, 'scenes.json'));
  });

  it("lists the context's camp keys, in its order, in the unknown-key message", () => {
    try { readTaxonomyFileFor(swapped, 'nope'); expect.unreachable(); } catch (e) {
      expect((e as { nextSteps: string[] }).nextSteps[0]).toBe('Use one of the known POV keys: skeptic, accelerationist, safetyist, situations');
    }
  });

  it("the map itself carries the context's file names, situations included, in the declared order", () => {
    expect(taxonomyFileMapOf(swapped)).toEqual({ skeptic: 'skeptic-v2.json', accelerationist: 'accel.json', safetyist: 'safetyist.json', situations: 'scenes.json' });
    expect(Object.keys(taxonomyFileMapOf(swapped))).toEqual(['skeptic', 'accelerationist', 'safetyist', 'situations']);
    expect(taxonomyFileMapOf(BUILTIN_AI_CONTEXT)).toEqual({ accelerationist: 'accelerationist.json', safetyist: 'safetyist.json', skeptic: 'skeptic.json', situations: 'situations.json' });
  });

  it("the unknown-key refusal of the swapped context says where it came from (read and write)", () => {
    for (const fn of [() => readTaxonomyFileFor(swapped, 'nope'), () => writeTaxonomyFileFor(swapped, 'nope', {})]) {
      try { fn(); expect.unreachable(); } catch (e) { expect((e as { problem: string }).problem).toBe('Unknown POV: "nope"'); }
    }
  });
});
