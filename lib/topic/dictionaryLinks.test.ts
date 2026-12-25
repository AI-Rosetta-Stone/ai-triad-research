// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// A topic's dictionary is read only through the safe path (t/3281), with real links. It sits here because lib/dictionary's
// tests are the data team's and do not run in CI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DictionaryLoader } from '../dictionary/loader.js';

const linkDir = (target: string, at: string): void => fs.symlinkSync(target, at, 'junction');
const put = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
const term = (name: string) => ({ $schema_version: '1.0.0', canonical_form: name, display_form: name });

describe('DictionaryLoader and links out of the topic folder', () => {
  let base: string;
  let pack: string;
  let outside: string;
  const loader = () => new DictionaryLoader(path.join(pack, 'dictionary'));
  const version = (dir: string) => put(path.join(dir, 'schema', 'version.json'), { schema_version: '1.0.0' });

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'dict-links-'));
    pack = path.join(base, 'pack');
    outside = path.join(base, 'outside');
    put(path.join(outside, 'standardized', 'secret.json'), term('secret'));
    version(outside);
    fs.mkdirSync(pack, { recursive: true });
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it('loads an ordinary dictionary, and an absent term folder is empty', () => {
    version(path.join(pack, 'dictionary'));
    put(path.join(pack, 'dictionary', 'standardized', 'a.json'), term('a'));
    expect(loader().listStandardized().map((t) => t.canonical_form)).toEqual(['a']);
    expect(loader().listColloquial()).toEqual([]);
  });

  it('says the version file is missing when there is no dictionary', () => {
    expect(() => loader().listStandardized()).toThrow(/version file not found/);
  });

  it('refuses a dictionary folder that is a link out of the topic', () => {
    linkDir(outside, path.join(pack, 'dictionary'));
    expect(() => loader().listStandardized()).toThrow(/outside the topic folder/);
  });

  it('refuses a term folder that is a link out of the topic', () => {
    version(path.join(pack, 'dictionary'));
    linkDir(path.join(outside, 'standardized'), path.join(pack, 'dictionary', 'standardized'));
    expect(() => loader().listStandardized()).toThrow(/outside the topic folder/);
  });
});
