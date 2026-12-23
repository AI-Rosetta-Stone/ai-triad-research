// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/2970 (incident), t/2990: the debate list scan must never move or overwrite a file it does not own. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { listDebateSessionsIndexed, debateFilePath } from './debateIndex.js';
import { isDebateSidecarFile, cliOutputSlug } from './debateSidecarFiles.js';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debate-scan-'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function put(name: string, body: unknown): string {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
  return text;
}
const debate = (id: string, title = id) => ({ id, title, created_at: '2026-01-01', updated_at: '2026-01-01', phase: 'completed', transcript: [] });
const read = (name: string) => fs.readFileSync(path.join(dir, name), 'utf-8');
const tree = () => (fs.readdirSync(dir, { recursive: true }) as string[]).map(f => f.replace(/\\/g, '/')).filter(f => f !== 'debates-index.json').sort();
const ids = () => listDebateSessionsIndexed(dir).map(s => s.id).sort();

describe('isDebateSidecarFile', () => {
  it('names comments, glossary and the debate-undefined leftover, not debates', () => {
    for (const f of ['debate-a-comments.json', 'debate-a-glossary.json', 'debate-undefined.json']) expect(isDebateSidecarFile(f)).toBe(true);
    for (const f of ['debate-a.json', 'my-topic-debate.json']) expect(isDebateSidecarFile(f)).toBe(false);
  });
});

describe('listDebateSessionsIndexed leaves other files alone (t/2970)', () => {
  it('does not move or change comments and glossary files', () => {
    put('debate-a.json', debate('a'));
    const kept = {
      'debate-a-comments.json': put('debate-a-comments.json', { comments: [{ text: 'one' }] }),
      'debate-a-glossary.json': put('debate-a-glossary.json', { terms: ['two'] }),
      'debate-b-comments.json': put('debate-b-comments.json', { comments: [{ text: 'three' }] }),
      'debate-undefined.json': put('debate-undefined.json', { comments: [] }),
    };
    const before = tree();
    expect(ids()).toEqual(['a']);
    expect(ids()).toEqual(['a']);
    expect(tree()).toEqual(before);
    for (const [name, text] of Object.entries(kept)) expect(read(name)).toBe(text);
  });

  it('leaves a file with no id or an unsafe id where it is', () => {
    put('debate-noid.json', { title: 'x' });
    put('slug-debate.json', { id: '../escape' });
    put('cli-runs/debate-numeric.json', { id: 7 });
    const before = tree();
    expect(ids()).toEqual([]);
    expect(tree()).toEqual(before);
    expect(console.warn).toHaveBeenCalledTimes(3);
  });

  it('never renames a top-level debate-*.json to match its id', () => {
    put('debate-copy.json', debate('a'));
    expect(ids()).toEqual([]);
    expect(tree()).toEqual(['debate-copy.json']);
  });

  it('keeps both files when the target already exists', () => {
    const current = put('debate-a.json', debate('a', 'newer'));
    const slug = put('topic-debate.json', debate('a', 'older slug'));
    const run = put('cli-runs/debate-a.json', debate('a', 'older run'));
    expect(listDebateSessionsIndexed(dir).map(s => s.title)).toEqual(['newer']);
    expect(read('debate-a.json')).toBe(current);
    expect(read('topic-debate.json')).toBe(slug);
    expect(read('cli-runs/debate-a.json')).toBe(run);
  });

  it('copies cli-runs output, lists a top-level CLI file in place, leaves every original byte for byte, and lists each debate once', () => {
    const originals: Record<string, string> = {
      'topic-debate.json': put('topic-debate.json', debate('s')),
      'cli-runs/debate-c.json': put('cli-runs/debate-c.json', debate('c')),
      'cli-runs/other-debate.json': put('cli-runs/other-debate.json', debate('d')),
      'cli-runs/debate-x-diagnostics.json': put('cli-runs/debate-x-diagnostics.json', { id: 'x' }),
      'cli-runs/broken-debate.json': put('cli-runs/broken-debate.json', '{ not json'),
      'notes.json': put('notes.json', { id: 'n' }),
    };
    const list = () => listDebateSessionsIndexed(dir).map(s => s.id).sort();
    expect(list()).toEqual(['c', 'd', 's']);
    expect(list()).toEqual(['c', 'd', 's']);
    for (const [name, text] of Object.entries(originals)) expect(read(name)).toBe(text);
    expect(tree()).toEqual([...Object.keys(originals), 'cli-runs', 'debate-c.json', 'debate-d.json'].sort());
  });

  it('finds a debate listed in place by its id, and the stored file once one exists', () => {
    put('topic-debate.json', debate('s'));
    expect(ids()).toEqual(['s']);
    expect(debateFilePath(dir, 's')).toBe(path.join(dir, 'topic-debate.json'));
    put('debate-s.json', debate('s', 'saved'));
    expect(listDebateSessionsIndexed(dir).map(x => x.title)).toEqual(['saved']);
    expect(debateFilePath(dir, 's')).toBe(path.join(dir, 'debate-s.json'));
    expect(debateFilePath(dir, 'absent')).toBe(path.join(dir, 'debate-absent.json'));
  });

  it('does not read an already-copied cli-runs file again while it is unchanged', () => {
    put('cli-runs/debate-c.json', debate('c'));
    expect(ids()).toEqual(['c']);
    expect(ids()).toEqual(['c']);
    const reads = vi.spyOn(fs, 'readFileSync');
    expect(ids()).toEqual(['c']);
    expect(reads.mock.calls.filter(c => String(c[0]).includes('cli-runs'))).toEqual([]);
    reads.mockRestore();
    fs.rmSync(path.join(dir, 'debate-c.json'));
    expect(ids()).toEqual(['c']);
    expect(fs.existsSync(path.join(dir, 'debate-c.json'))).toBe(true);
  });

  it('stays deleted when the stored debate and its CLI original are both removed', () => {
    put('cli-runs/debate-c.json', debate('c'));
    expect(ids()).toEqual(['c']);
    fs.rmSync(path.join(dir, 'debate-c.json'));
    fs.rmSync(path.join(dir, 'cli-runs/debate-c.json'));
    expect(ids()).toEqual([]);
  });
});

describe('cliOutputSlug (t/2996)', () => {
  it('keeps a CLI run whose slug starts debate- listable, and its companion files out of the list', () => {
    const slug = cliOutputSlug('debate-on-licensing');
    expect(slug).toBe('run-debate-on-licensing');
    put(`${slug}-debate.json`, debate('s1'));
    put(`${slug}-diagnostics.json`, { id: 's1' });
    expect(ids()).toEqual(['s1']);
    expect(tree()).toEqual([`${slug}-debate.json`, `${slug}-diagnostics.json`]);
  });

  it('leaves every other slug as it was', () => {
    expect(cliOutputSlug('licensing-debate')).toBe('licensing-debate');
    expect(cliOutputSlug('Debate')).toBe('run-Debate');
  });
});
