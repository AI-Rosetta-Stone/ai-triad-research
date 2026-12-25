// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { loadPackVoices } from './packVoices.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../topic/__fixtures__/two-pack/pack-a');

describe('the voices of another topic', () => {
  let root: string;
  const pack = () => createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(root, 'topic.json'), 'utf8')), 'pack-a'), { packRoot: root });
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oped-voices-'));
    fs.cpSync(FIXTURE, root, { recursive: true });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('speaks from the pack persona of each camp', () => {
    const topic = pack();
    const voices = loadPackVoices(topic);
    expect([...voices.keys()]).toEqual(topic.campKeys);
    const camp = topic.camps[0];
    const voice = voices.get(camp.key)!;
    expect(voice.label).toBe(camp.label);
    expect(voice.provenance.file).toBe(camp.persona);
    expect(voice.soul.personality).toBe(JSON.parse(fs.readFileSync(path.join(root, camp.persona), 'utf8')).personality);
  });

  it('refuses a missing persona, never substituting another voice', () => {
    const topic = pack();
    fs.rmSync(path.join(root, topic.camps[0].persona));
    expect(() => loadPackVoices(topic)).toThrow(/persona file is absent/);
  });

  it('refuses a persona folder linked out of the topic', () => {
    const topic = pack();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'oped-outside-'));
    fs.cpSync(path.join(root, 'personas'), outside, { recursive: true });
    fs.rmSync(path.join(root, 'personas'), { recursive: true });
    fs.symlinkSync(outside, path.join(root, 'personas'), 'junction');
    expect(() => loadPackVoices(topic)).toThrow(/unreadable|outside the topic folder/);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});
