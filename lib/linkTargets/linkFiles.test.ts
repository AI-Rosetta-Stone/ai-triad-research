// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Glossary link targets are read and written only through the safe path (t/3282), with real junctions.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeDataRoot, type TestRoot } from './__fixtures__/dataRoot.js';
import { addOrganization, addVocabularyTerm, type AddInput } from './addEntry.js';
import { readText } from './linkFiles.js';
import { fileLinkSources } from './loadLinkRegistries.js';

const input = (fields: AddInput['fields']): AddInput => ({
  term: 'Harbour Compact', aliases: [], definition: 'A group.', origin: { debate_id: 'd-1', entry_id: 'e-1' }, actor: 'tester', fields,
});

describe('lib/linkTargets and links out of the data folder', () => {
  let t: TestRoot;
  let outside: string;

  beforeEach(() => {
    t = makeDataRoot();
    outside = fs.mkdtempSync(`${t.root}-outside-`);
  });
  afterEach(() => {
    t.cleanup();
    fs.rmSync(outside, { recursive: true, force: true });
  });

  /** Moves a folder of the data root outside it and leaves a junction in its place. */
  function linkOut(folder: string): string {
    const moved = path.join(outside, path.basename(folder));
    fs.renameSync(folder, moved);
    fs.symlinkSync(moved, folder, 'junction');
    return moved;
  }
  const contents = (dir: string): string =>
    (fs.readdirSync(dir, { recursive: true }) as string[]).sort().map((f) => {
      const file = path.join(dir, f);
      return fs.statSync(file).isFile() ? `${f}:${fs.readFileSync(file, 'utf-8')}` : f;
    }).join('\n');

  it('refuses to add when the taxonomy folder links out, and writes nothing there', async () => {
    const moved = linkOut(t.taxonomyDir);
    const before = contents(moved);
    await expect(addOrganization(t.paths, input({ type: 'think_tank' }))).rejects.toThrow(/outside the topic folder/);
    expect(contents(moved)).toBe(before);
  });

  it('refuses to add a term when the standardized folder links out, and writes nothing there', async () => {
    const moved = linkOut(t.paths.dictionaryStandardizedDir);
    const before = contents(moved);
    await expect(addVocabularyTerm(t.paths, input({ primary_camp_origin: 'safetyist' }))).rejects.toThrow(/outside the topic folder/);
    expect(contents(moved)).toBe(before);
  });

  it.runIf(process.platform === 'win32')('keeps the data folder as the root when the path differs only in letter case', () => {
    linkOut(t.taxonomyDir);
    expect(() => readText(path.join(t.taxonomyDir, 'organizations.json'), t.root.toUpperCase())).toThrow(/outside the topic folder/);
  });

  it('refuses to read a registry through a folder that links out', () => {
    linkOut(t.taxonomyDir);
    const sources = fileLinkSources({ taxonomyDir: t.taxonomyDir, dictionaryDir: t.dictionaryDir });
    expect(() => sources.organization()).toThrow(/outside the topic folder/);
  });
});
