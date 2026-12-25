// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3284: the loader does not follow a link out of a topic folder. Real links: junctions on Windows, directory symlinks elsewhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { convertToMarkdown, loadVocabularyDir } from './taxonomyLoader.js';

let base: string;
let pack: string;
let outside: string;
const write = (file: string, text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const link = (target: string, at: string): void => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(target, at, 'junction'); };

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'loader-'));
  pack = path.join(base, 'pack');
  outside = path.join(base, 'outside');
  write(path.join(pack, 'topic.json'), '{}');
  write(path.join(outside, 'snapshot.md'), 'a private file');
  write(path.join(outside, 'standardized', 'secret.json'), '{"term":"secret"}');
});
afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

describe('the loader reads a topic\'s files only through the safe path', () => {
  it('reads a topic\'s own document and word list', async () => {
    write(path.join(pack, 'sources', 'own', 'snapshot.md'), 'our own text');
    write(path.join(pack, 'dictionary', 'standardized', 'term.json'), '{"term":"own"}');
    await expect(convertToMarkdown(path.join(pack, 'sources', 'own'))).resolves.toBe('our own text');
    expect(loadVocabularyDir(path.join(pack, 'dictionary')).standardized).toEqual([{ term: 'own' }]);
  });

  it('refuses a source document that links out of the topic folder', async () => {
    link(outside, path.join(pack, 'sources', 'leak'));
    await expect(convertToMarkdown(path.join(pack, 'sources', 'leak'))).rejects.toThrow(/outside the topic folder/);
  });

  it('reads no word list from a folder that links out, even one that brings its own topic.json', () => {
    write(path.join(outside, 'topic.json'), '{}');
    link(outside, path.join(pack, 'dictionary'));
    expect(loadVocabularyDir(path.join(pack, 'dictionary')).standardized).toEqual([]);
  });

  it('follows a link that is not inside any topic folder, as before', async () => {
    link(outside, path.join(base, 'mine'));
    await expect(convertToMarkdown(path.join(base, 'mine'))).resolves.toBe('a private file');
  });
});
