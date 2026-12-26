// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3475: the drafted ideas, voices and voice check of a new topic, read from its folder.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { createSetupReads } from '../topicSetup/setupReads.js';

const fixture = path.resolve(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-reads-'));
const tfs = guardedFs(root);
const pack = path.join(root, 'pack');
const manifest = JSON.parse(fs.readFileSync(path.join(fixture, 'topic.json'), 'utf8')) as { topic: { taxonomyDir: string }; camps: { key: string; label: string; persona?: string }[] };
const reads = createSetupReads(() => pack);

const write = (file: string, value: unknown) => {
  const full = path.join(pack, file);
  tfs.mkdirSync(path.dirname(full), { recursive: true });
  tfs.writeFileSync(full, typeof value === 'string' ? value : JSON.stringify(value));
};

beforeAll(() => { fs.cpSync(fixture, pack, { recursive: true }); });
afterAll(() => { tfs.rmSync(root, { recursive: true, force: true }); });

describe('the step 4 and 5 reads', () => {
  it('give every idea with its place in its file, oldest file first', async () => {
    const dir = `${manifest.topic.taxonomyDir}/proposals`;
    expect(await reads.readSeeds()).toEqual({ state: 'absent' });
    const idea = (suggested_id: string) => ({ pov: 'builder', suggested_id, label: suggested_id, status: 'pending' });
    write(`${dir}/seed-20260102-000000000.json`, { proposals: [idea('c')] });
    write(`${dir}/seed-20260101-000000000.json`, { generated_at: '2026-01-01T00:00:00Z', proposals: [idea('a'), idea('b')] });
    write(`${dir}/proposal-20260101.json`, 'not read');
    expect(await reads.readSeeds()).toMatchObject({
      state: 'ok',
      files: [
        { file: 'seed-20260101-000000000.json', proposals: [{ index: 0, suggested_id: 'a' }, { index: 1, suggested_id: 'b' }] },
        { file: 'seed-20260102-000000000.json', proposals: [{ index: 0, suggested_id: 'c' }] },
      ],
    });
  });

  it('give each camp its voice, or null', async () => {
    const read = await reads.readVoices();
    expect(read).toMatchObject({ state: 'ok' });
    if (read.state !== 'ok') return;
    expect(read.voices.map((v) => v.camp)).toEqual(manifest.camps.map((c) => c.key));
  });

  it('name the camp, not its key, when a voice cannot be read', async () => {
    const camp = manifest.camps[manifest.camps.length - 1];
    const file = camp.persona ?? `personas/${camp.key}.soul.json`;
    write(file, '{');
    expect(await reads.readVoices()).toEqual({ state: 'invalid', problem: `The voice for ${camp.label} could not be read.` });
    tfs.rmSync(path.join(pack, file));
  });

  it('give the newest voice check only, and say a broken one cannot be read', async () => {
    write('debates/persona-test-20260101-000000-debate.json', { transcript: [{ speaker: 'builder', type: 'statement', content: 'old' }] });
    write('debates/persona-test-20260102-000000-debate.json', { transcript: [{ speaker: 'builder', type: 'statement', content: 'new', extra: 1 }] });
    expect(await reads.readTestDebate()).toEqual({ state: 'ok', file: 'persona-test-20260102-000000-debate.json', transcript: [{ speaker: 'builder', type: 'statement', content: 'new' }] });
    write('debates/persona-test-20260103-000000-debate.json', '{');
    expect(await reads.readTestDebate()).toMatchObject({ state: 'invalid' });
  });

  it('name a seed file only when the topic has it', () => {
    expect(reads.seedPath('seed-20260101-000000000.json')).toBe(`${manifest.topic.taxonomyDir}/proposals/seed-20260101-000000000.json`);
    expect(reads.seedPath('seed-20990101-000000000.json')).toBeNull();
    expect(reads.seedPath('proposal-20260101.json')).toBeNull();
  });

  it('are absent with no topic open', async () => {
    const none = createSetupReads(() => null);
    expect([await none.readSeeds(), await none.readVoices(), await none.readTestDebate()]).toEqual([{ state: 'absent' }, { state: 'absent' }, { state: 'absent' }]);
  });
});
