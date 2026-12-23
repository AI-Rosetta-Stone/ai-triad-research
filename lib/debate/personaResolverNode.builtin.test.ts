// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// #8434 (Quality review): the desktop main build ships only the JSON some module imports, so the built-in personas must not be read
// from disk at run time, and every persona the built-in manifest names must be one of the imported ones.

import { describe, it, expect, vi } from 'vitest';

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const refuse = () => { throw new Error('no soul-docs folder in this build'); };
  return { ...real, default: { ...real, readFileSync: refuse }, readFileSync: refuse };
});

import { builtinPersonaReader } from './personaResolverNode.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

describe('the built-in personas ship with every build', () => {
  it('serves every persona file the built-in manifest names without reading the disk', () => {
    const files = BUILTIN_AI_CONTEXT.personaFiles();
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      expect(JSON.parse(builtinPersonaReader(file))).toMatchObject({ label: expect.any(String) });
    }
  });
});
