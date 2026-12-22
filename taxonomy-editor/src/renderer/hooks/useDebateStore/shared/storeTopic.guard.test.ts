// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33 item 1): the debate store's topic accessor is importable only under hooks/useDebateStore/, so components keep
// useTopic() and a function that can be handed a topic takes it as an argument.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

const RENDERER = resolve(__dirname, '../../..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const rel = (f: string): string => f.slice(RENDERER.length + 1).split('\\').join('/');

describe('who may import the debate store topic accessor (t/2778)', () => {
  it('only files under hooks/useDebateStore/ import shared/storeTopic', () => {
    const importers = sourceFiles(RENDERER)
      .map(f => ({ path: rel(f), text: readFileSync(f, 'utf-8') }))
      .filter(f => /from\s+['"][^'"]*\/storeTopic['"]|(?:import|require)\s*\(\s*['"][^'"]*storeTopic['"]/.test(f.text))
      .map(f => f.path);
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter(p => !p.startsWith('hooks/useDebateStore/'))).toEqual([]);
  }, 60_000);
});
