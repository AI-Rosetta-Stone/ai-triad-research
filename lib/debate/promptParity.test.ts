// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952 (phase 0 of the platform separation, t/1931): the AI topic's prompts, character for character.
// Every function exported from lib/debate/prompts/*.ts and envelopes.ts must have a case (or a stated reason it is not a prompt), every prompt
// constant is snapshotted, and each rendering must equal the committed snapshot. See promptParity/harness.ts.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODULES, PROMPT_DIR_MODULES, EXTRA_PROMPT_MODULES, type ModuleCases } from './promptParity/registry.js';
import { compareToSnapshot, serialise, snapshotKeysOnDisk, firstDifference } from './promptParity/harness.js';
import { resetPromptState, PACK_DOMAIN } from './promptParity/scenario.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

interface Loaded { real: Record<string, unknown>; mod: ModuleCases }
const loaded: Record<string, Loaded> = {};
/** key -> renderer, for every function case and every constant. */
const renderers = new Map<string, () => unknown>();

beforeAll(async () => {
  for (const [name, m] of Object.entries(MODULES)) {
    const real = await m.load();
    const mod = await m.cases();
    loaded[name] = { real, mod };
    for (const [key, fn] of Object.entries(mod.cases)) renderers.set(key, fn);
    for (const [exp, value] of Object.entries(real)) {
      if (typeof value !== 'function' && !(exp in mod.excluded)) renderers.set(`${name}.${exp}`, () => value);
    }
  }
});

const render = (key: string): string => { resetPromptState(); return serialise(renderers.get(key)!()); };

describe('prompt parity: coverage (a new prompt cannot be missed)', () => {
  it('every prompt file in lib/debate/prompts is registered', () => {
    const onDisk = fs.readdirSync(path.join(HERE, 'prompts')).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).map(f => f.slice(0, -3)).sort();
    expect(onDisk).toEqual([...PROMPT_DIR_MODULES].sort());
  });

  it('every additional prompt source outside prompts/ stays registered (t/2746)', () => {
    expect(Object.keys(MODULES)).toEqual(expect.arrayContaining([...EXTRA_PROMPT_MODULES]));
  });

  it('every exported function has a case or a stated reason, and every case names a real function', () => {
    const problems: string[] = [];
    for (const [name, { real, mod }] of Object.entries(loaded)) {
      const fns = Object.entries(real).filter(([, v]) => typeof v === 'function').map(([k]) => k);
      for (const fn of fns) {
        const has = Object.keys(mod.cases).some(k => k === `${name}.${fn}` || k.startsWith(`${name}.${fn}@`));
        if (!has && !(fn in mod.excluded)) problems.push(`${name}.${fn}: exported prompt function with no parity case (add one in promptParity/cases/${name}.ts, or list it in "excluded" with the reason it is not a prompt)`);
        if (has && fn in mod.excluded) problems.push(`${name}.${fn}: has a case AND is excluded`);
      }
      for (const key of Object.keys(mod.cases)) {
        const fn = key.slice(name.length + 1).split('@')[0];
        if (!key.startsWith(`${name}.`) || typeof real[fn] !== 'function') problems.push(`${key}: no such exported function in ${name}`);
      }
      for (const ex of Object.keys(mod.excluded)) if (!(ex in real)) problems.push(`${name}.${ex}: excluded, but not exported`);
    }
    expect(problems).toEqual([]);
  });

  it('every snapshot on disk belongs to a case (no stale snapshot)', () => {
    expect(snapshotKeysOnDisk().filter(k => !renderers.has(k))).toEqual([]);
  });
});

describe('prompt parity: harness', () => {
  it('all 12 identity-site fixture cases take the pack domain and never the AI identity phrase (t/2796)', () => {
    const keys = [...renderers.keys()].filter(k => k.endsWith('@pack-domain'));
    expect(keys).toHaveLength(12);
    for (const key of keys) {
      const rendered = render(key);
      expect(rendered, key).toContain(`perspective on ${PACK_DOMAIN}`);
      expect(rendered, key).not.toContain('perspective on AI policy');
    }
  });

  it('names the first differing position', () => {
    expect(firstDifference('abc\ndef', 'abc\ndeX')).toMatchObject({ index: 6, line: 2, column: 3 });
    expect(firstDifference('same', 'same')).toBeNull();
    expect(firstDifference('abc', 'abcd')).toMatchObject({ index: 3 });
  });
});

describe('prompt parity: snapshots', () => {
  it('renders every case and constant exactly as committed, and renders the same twice', () => {
    const failures: string[] = [];
    for (const key of [...renderers.keys()].sort()) {
      const first = render(key);
      if (render(key) !== first) { failures.push(`${key}: not deterministic (two renderings differ)`); continue; }
      const r = compareToSnapshot(key, first);
      if (!r.ok) failures.push(r.message);
    }
    expect(failures).toEqual([]);
  });
});
