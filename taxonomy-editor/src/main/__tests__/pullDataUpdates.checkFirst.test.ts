// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3595: the data update checks before it touches anything, changes nothing when local changes cannot be
 * combined, and rebuilds embeddings.json instead of merging it. Real git on throwaway repositories; `electron`,
 * `fileIO` and the model are stand-ins.
 */

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { guardedFs, type GuardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { serializeEmbeddingsFile } from '../embeddingsFormat.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const hoisted = vi.hoisted(() => ({
  dataRoot: '',
  embed: null as null | ((items: { id: string; text: string }[]) => Promise<Record<string, number[]>>),
  failWrite: false,
  /** git arguments that fail when a command holds them. */
  failGit: [] as string[],
  skipCheck: false,
}));

vi.mock('electron', () => ({ net: { fetch: async () => ({ ok: true, status: 200 }) } }));
vi.mock('../fileIO.js', async () => {
  const { join, dirname } = await import('path');
  const { guardedFs: guard } = await import('../../../../lib/electron-shared/__tests__/tempRootGuard.js');
  return {
    resolveDataPath: (sub: string) => join(hoisted.dataRoot, sub),
    writeStringAtomic: (file: string, text: string, why: string) => {
      if (hoisted.failWrite && why.includes('recalculated')) throw new Error('stopped before the write');
      guard(dirname(hoisted.dataRoot)).writeFileSync(file, text);
    },
  };
});
vi.mock('child_process', async (actual) => {
  const real = await actual<typeof import('child_process')>();
  const execFile = (file: string, args: string[], options: object, done: (err: unknown, stdout: string, stderr: string) => void) => (
    hoisted.failGit.some((f) => args.join(' ').includes(f))
      ? done(Object.assign(new Error('git failed'), { code: 128 }), '', 'git failed')
      : real.execFile(file, args, options, done));
  return { ...real, default: { ...real, execFile }, execFile };
});
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), embedItems: (items: { id: string; text: string }[]) => hoisted.embed!(items) }));
vi.mock('../dataUpdatePrecheck.js', async (actual) => {
  const real = await actual<typeof import('../dataUpdatePrecheck.js')>();
  return {
    ...real,
    findUpdateBlockers: (...args: Parameters<typeof real.findUpdateBlockers>) => (hoisted.skipCheck
      ? Promise.resolve({ clashes: [], inTheWay: [], resultTree: '', rebuild: false })
      : real.findUpdateBlockers(...args)),
  };
});

import { pullDataUpdates } from '../dataUpdateChecker.js';
import { blockedMessage } from '../dataUpdatePrecheck.js';

// Git hooks export GIT_DIR and friends; inherited, they would point these calls at the repo running the hook.
const savedGitEnv: Record<string, string> = {};
beforeAll(() => {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('GIT_')) { savedGitEnv[k] = process.env[k]!; delete process.env[k]; }
  }
});
afterAll(() => { Object.assign(process.env, savedGitEnv); });

const CAMP = 'taxonomy/Origin/accelerationist.json';
const VECTORS = 'taxonomy/Origin/embeddings.json';

let tmp = '';
let tfs: GuardedFs;
const seed = () => path.join(tmp, 'seed');
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf-8', windowsHide: true }).trim();
const read = (rel: string) => fs.readFileSync(path.join(hoisted.dataRoot, rel), 'utf-8');
const write = (root: string, rel: string, text: string) => {
  tfs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  tfs.writeFileSync(path.join(root, rel), text);
};
const commit = (root: string, message: string) => { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', message); };
/** The update the person has not downloaded yet. */
const publish = (files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) write(seed(), rel, text);
  commit(seed(), 'upstream');
  git(seed(), 'push', '-q', 'origin', 'HEAD:main');
};

/** Ideas far enough apart in the file that edits to two of them combine. */
const camp = (ideas: Record<string, string>) =>
  `${JSON.stringify({ nodes: Object.entries(ideas).map(([id, description]) => ({ id, label: id, spacer: ['.', '.', '.'], description })) }, null, 2)}\n`;
const BASE_IDEAS = { 'acc-1': 'first', 'acc-2': 'second' };

const vectorOf = (text: string) => [text.length, text.charCodeAt(0), 0.5, 1];
const fakeModel = async (items: { id: string; text: string }[]) => Object.fromEntries(items.map((i) => [i.id, vectorOf(i.text)]));
const vectors = (generated: string, entries: Record<string, number[]>) => serializeEmbeddingsFile({
  model: 'm', dimension: 4, generated_at: generated, node_count: Object.keys(entries).length,
  nodes: Object.fromEntries(Object.entries(entries).map(([id, vector]) => [id, { pov: 'accelerationist', vector, exclusion_vector: null }])),
} as never);
const entry = (id: string) => (JSON.parse(read(VECTORS)) as { nodes: Record<string, { vector: number[]; exclusion_vector: number[] | null }> }).nodes[id];

/** Every file outside .git, the commit, the index state and the stash list. */
function folderState(): string {
  const root = hoisted.dataRoot;
  const files = (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.split(path.sep)[0] !== '.git' && fs.statSync(path.join(root, f)).isFile())
    .sort()
    .map((f) => `${f}\n${fs.readFileSync(path.join(root, f), 'base64')}`);
  return [git(root, 'rev-parse', 'HEAD'), git(root, 'status', '--porcelain'), git(root, 'stash', 'list'), ...files].join('\n');
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't3595-'));
  tfs = guardedFs(tmp);
  hoisted.embed = fakeModel;
  hoisted.failWrite = false;
  hoisted.failGit = [];
  hoisted.skipCheck = false;
  const origin = path.join(tmp, 'origin.git');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', '-c', 'core.autocrlf=false', origin, seed());
  write(seed(), CAMP, camp(BASE_IDEAS));
  write(seed(), VECTORS, vectors('old', { 'acc-1': [1, 1, 1, 1], 'acc-2': [2, 2, 2, 2] }));
  write(seed(), 'summaries/doc.json', '{"s":1}\n');
  write(seed(), '.gitignore', '*.local\n');
  commit(seed(), 'seed');
  git(seed(), 'push', '-q', 'origin', 'HEAD:main');
  hoisted.dataRoot = path.join(tmp, 'data');
  git(tmp, 'clone', '-q', '-c', 'core.autocrlf=false', origin, hoisted.dataRoot);
  git(hoisted.dataRoot, 'config', 'user.name', 't');
  git(hoisted.dataRoot, 'config', 'user.email', 't@t');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  tfs.rmSync(tmp, { recursive: true, force: true });
});

/** Runs an update that should be refused; `untouched` = every file, the commit, the index and the stash are as before. */
async function update(): Promise<{ success: boolean; message: string; untouched: boolean }> {
  const before = folderState();
  const { success, message } = await pullDataUpdates();
  return { success, message, untouched: folderState() === before };
}
const refused = (naming: string) => ({ success: false, untouched: true, message: expect.stringContaining(naming) });

describe('check first (t/3595)', () => {
  it('combines edits to the same file that do not touch the same lines', async () => {
    write(hoisted.dataRoot, CAMP, camp({ 'acc-1': 'first, mine', 'acc-2': 'second' }));
    publish({ [CAMP]: camp({ 'acc-1': 'first', 'acc-2': 'second, theirs' }) });
    expect((await pullDataUpdates()).success).toBe(true);
    expect(read(CAMP)).toContain('first, mine');
    expect(read(CAMP)).toContain('second, theirs');
  });

  it('changes nothing when uncommitted edits clash', async () => {
    write(hoisted.dataRoot, CAMP, camp({ ...BASE_IDEAS, 'acc-1': 'mine' }));
    write(hoisted.dataRoot, 'summaries/doc.json', '{"s":2}\n');
    publish({ [CAMP]: camp({ ...BASE_IDEAS, 'acc-1': 'theirs' }) });
    const result = await update();
    expect(result).toEqual(refused(CAMP));
    expect(result.message).toContain('Nothing in your data folder was changed');
  });

  it('changes nothing when a local commit clashes', async () => {
    write(hoisted.dataRoot, CAMP, camp({ ...BASE_IDEAS, 'acc-1': 'mine' }));
    commit(hoisted.dataRoot, 'local');
    publish({ [CAMP]: camp({ ...BASE_IDEAS, 'acc-1': 'theirs' }) });
    expect(await update()).toEqual(refused(CAMP));
  });

  it('changes nothing when an untracked file is in the way', async () => {
    write(hoisted.dataRoot, 'summaries/new.json', '{"mine":true}\n');
    publish({ 'summaries/new.json': '{"theirs":true}\n' });
    expect(await update()).toEqual(refused('summaries/new.json'));
  });

  it('changes nothing when an ignored file would be overwritten', async () => {
    write(hoisted.dataRoot, 'notes.local', 'mine\n');
    write(seed(), '.gitignore', '');
    publish({ 'notes.local': 'theirs\n' });
    expect(await update()).toEqual(refused('notes.local'));
  });

  it('still reports an applied update when git then cannot list conflicting files', async () => {
    publish({ 'summaries/new.json': '{}\n' });
    hoisted.failGit = ['--diff-filter=U'];
    expect((await pullDataUpdates()).success).toBe(true);
  });

  const rebasing = () => ['rebase-merge', 'rebase-apply'].some((d) => fs.existsSync(path.join(hoisted.dataRoot, '.git', d)));

  it('ends a rebase that stops partway, leaving the same commit and files', async () => {
    write(hoisted.dataRoot, CAMP, camp({ ...BASE_IDEAS, 'acc-1': 'mine' }));
    commit(hoisted.dataRoot, 'local');
    write(hoisted.dataRoot, 'summaries/doc.json', '{"s":2}\n');
    publish({ [CAMP]: camp({ ...BASE_IDEAS, 'acc-1': 'theirs' }) });
    hoisted.skipCheck = true;
    const before = folderState();
    expect((await pullDataUpdates()).success).toBe(false);
    expect(rebasing()).toBe(false);
    expect(folderState()).toBe(before);
  });

  it('leaves a rebase the person already has in progress alone', async () => {
    write(hoisted.dataRoot, CAMP, camp({ ...BASE_IDEAS, 'acc-1': 'mine' }));
    commit(hoisted.dataRoot, 'local');
    publish({ [CAMP]: camp({ ...BASE_IDEAS, 'acc-1': 'theirs' }) });
    git(hoisted.dataRoot, 'fetch', '-q', 'origin');
    expect(() => git(hoisted.dataRoot, 'rebase', 'origin/main')).toThrow();
    const result = await pullDataUpdates();
    expect(result.message).toContain('A git rebase was left unfinished');
    expect(rebasing()).toBe(true);
  });

  it('keeps the after-the-fact check: a clash that got past the first one is never reported as success', async () => {
    write(hoisted.dataRoot, CAMP, camp({ ...BASE_IDEAS, 'acc-1': 'mine' }));
    publish({ [CAMP]: camp({ ...BASE_IDEAS, 'acc-1': 'theirs' }) });
    hoisted.skipCheck = true;
    const result = await pullDataUpdates();
    expect(result.success).toBe(false);
    expect(result.message).toContain('stash@{0}');
    expect(git(hoisted.dataRoot, 'stash', 'list')).toContain('autostash');
  });
});

describe('the refusal words (Design, t/3595)', () => {
  const lead = 'Nothing in your data folder was changed.';
  const many = Array.from({ length: 12 }, (_, i) => `f${i}.json`);

  it('words a clash, a file in the way, and both', () => {
    expect(blockedMessage({ clashes: ['a.json'], inTheWay: [] }))
      .toBe(`${lead} Your changes on this computer can't be combined with the update in these files: a.json.`);
    expect(blockedMessage({ clashes: [], inTheWay: ['b.json'] }))
      .toBe(`${lead} The update would overwrite files that exist only on this computer: b.json. Move them somewhere else, then update again.`);
    expect(blockedMessage({ clashes: ['a.json'], inTheWay: ['b.json'] }))
      .toBe(`${lead} Your changes on this computer can't be combined with the update in these files: a.json. It would also overwrite files that exist only on this computer: b.json.`);
  });

  it('lists ten files and counts the rest', () => {
    expect(blockedMessage({ clashes: many, inTheWay: [] })).toContain('f9.json and 2 more.');
  });
});

describe('embeddings.json changed on both sides (t/3595)', () => {
  const PUBLISHED = vectors('new', { 'acc-1': [1.5, 1, 1, 1], 'acc-2': [2.5, 2, 2, 2] });
  const LOCAL = vectors('old', { 'acc-1': [9, 9, 9, 9], 'acc-2': [8, 8, 8, 8], 'acc-3': [7, 7, 7, 7] });
  const EDITED = 'first, mine. Excludes: cats.';

  beforeEach(() => {
    write(hoisted.dataRoot, CAMP, camp({ 'acc-1': EDITED, 'acc-2': 'second', 'acc-3': 'brand new' }));
    write(hoisted.dataRoot, VECTORS, LOCAL);
    publish({ [VECTORS]: PUBLISHED });
  });

  it('recalculates the edited and new ideas and takes the published vector for the rest', async () => {
    const result = await pullDataUpdates();
    expect(result).toMatchObject({ success: true });
    expect(result.staleNodeIds).toBeUndefined();
    expect(entry('acc-1')).toMatchObject({ vector: vectorOf(EDITED), exclusion_vector: vectorOf('cats') });
    expect(entry('acc-2').vector).toEqual([2.5, 2, 2, 2]);
    expect(entry('acc-3').vector).toEqual(vectorOf('brand new'));
    expect(read('.git/aitriad-embeddings.local.json')).toBe(LOCAL);
    expect(git(hoisted.dataRoot, 'stash', 'list')).toBe('');
  });

  it('recalculates nothing when the published text already matches', async () => {
    publish({ [VECTORS]: vectors('newer', { 'acc-1': [1.5, 1, 1, 1], 'acc-2': [2.5, 2, 2, 2], 'acc-3': [3.5, 3, 3, 3] }) });
    publish({ [CAMP]: camp({ 'acc-1': EDITED, 'acc-2': 'second', 'acc-3': 'brand new' }) });
    git(hoisted.dataRoot, 'checkout', '--', CAMP);
    const model = vi.fn(fakeModel);
    hoisted.embed = model;
    expect((await pullDataUpdates()).success).toBe(true);
    expect(model).not.toHaveBeenCalled();
    expect(read(VECTORS)).toBe(vectors('newer', { 'acc-1': [1.5, 1, 1, 1], 'acc-2': [2.5, 2, 2, 2], 'acc-3': [3.5, 3, 3, 3] }));
  });

  it('keeps a vector for an idea whose text is published but whose vector is not yet', async () => {
    // The update carries the same new idea, and its vectors are rebuilt later.
    publish({ [CAMP]: camp({ 'acc-1': EDITED, 'acc-2': 'second', 'acc-3': 'brand new' }) });
    git(hoisted.dataRoot, 'checkout', '--', CAMP);
    expect(await pullDataUpdates()).toMatchObject({ success: true });
    expect(entry('acc-3').vector).toEqual(vectorOf('brand new'));
    expect(entry('acc-1').vector).toEqual([1.5, 1, 1, 1]);
  });

  it('keeps local-only and locally recalculated entries that no idea file holds, and drops what the update removed', async () => {
    const kinds = (generated: string, entries: Record<string, [string, number[]]>) => serializeEmbeddingsFile({
      model: 'm', dimension: 4, generated_at: generated, node_count: Object.keys(entries).length,
      nodes: Object.fromEntries(Object.entries(entries).map(([id, [pov, vector]]) => [id, { pov, vector, exclusion_vector: null }])),
    } as never);
    const shared: Record<string, [string, number[]]> = { 'acc-1': ['accelerationist', [1, 1, 1, 1]], 'acc-2': ['accelerationist', [2, 2, 2, 2]] };
    git(hoisted.dataRoot, 'checkout', '--', VECTORS, CAMP);
    publish({ [VECTORS]: kinds('base', { ...shared, 'pol-1': ['policy', [3, 3, 3, 3]], 'pol-2': ['policy', [4, 4, 4, 4]], 'pol-gone': ['policy', [5, 5, 5, 5]], 'pol-3': ['policy', [7, 7, 7, 7]] }) });
    git(hoisted.dataRoot, 'pull', '-q');
    write(hoisted.dataRoot, VECTORS, kinds('mine', { ...shared, 'pol-1': ['policy', [30, 3, 3, 3]], 'pol-2': ['policy', [4, 4, 4, 4]], 'pol-gone': ['policy', [5, 5, 5, 5]], 'pol-3': ['policy', [70, 7, 7, 7]], 'pol-new': ['policy', [6, 6, 6, 6]] }));
    // pol-1 differs only by library noise, pol-2 and pol-3 were reworded upstream.
    publish({ [VECTORS]: kinds('theirs', { ...shared, 'pol-1': ['policy', [3.00001, 3, 3, 3]], 'pol-2': ['policy', [4.5, 4, 4, 4]], 'pol-3': ['policy', [7.5, 7, 7, 7]] }) });

    expect(await pullDataUpdates()).toMatchObject({ success: true });

    expect(entry('pol-new').vector).toEqual([6, 6, 6, 6]);
    expect(entry('pol-1').vector).toEqual([30, 3, 3, 3]);
    expect(entry('pol-2').vector).toEqual([4.5, 4, 4, 4]);
    expect(entry('pol-3').vector).toEqual([7.5, 7, 7, 7]);
    expect(entry('pol-gone')).toBeUndefined();
  });

  it('keeps the local vector, and lists the idea, when recalculation fails', async () => {
    write(hoisted.dataRoot, CAMP, camp({ 'acc-1': EDITED, 'acc-2': 'second', 'acc-3': 'brand new', 'acc-4': 'never embedded' }));
    hoisted.embed = async () => { throw new Error('no model'); };
    const result = await pullDataUpdates();
    expect(result.success).toBe(true);
    expect(result.staleNodeIds).toEqual(['acc-1', 'acc-3', 'acc-4']);
    expect(entry('acc-1').vector).toEqual([9, 9, 9, 9]);
    expect(entry('acc-2').vector).toEqual([2.5, 2, 2, 2]);
    expect(entry('acc-3').vector).toEqual([7, 7, 7, 7]);
    expect(entry('acc-4')).toBeUndefined();
    expect(vi.mocked(console.warn).mock.calls.some((c) => String(c[0]).includes('acc-4'))).toBe(true);
  });

  it('leaves readable files when it stops between the update and the write', async () => {
    hoisted.failWrite = true;
    const result = await pullDataUpdates();
    expect(result.success).toBe(true);
    expect(result.warning).toContain('The update was applied');
    expect(result.warning).toContain('acc-1, acc-3');
    expect(result.warning).toContain('aitriad-embeddings.local.json');
    expect(result.staleNodeIds).toEqual(['acc-1', 'acc-3']);
    expect(read(VECTORS)).toBe(PUBLISHED);
    expect(read(CAMP)).toContain(EDITED);
    expect(read('.git/aitriad-embeddings.local.json')).toBe(LOCAL);
  });

  it('names the local copy even when git cannot say where it is', async () => {
    hoisted.failWrite = true;
    hoisted.embed = async (items) => { hoisted.failGit = []; return fakeModel(items); };
    const before = vi.mocked(console.warn);
    before.mockImplementation((line) => { if (String(line).includes('is kept at')) hoisted.failGit = ['--git-path aitriad']; });
    const result = await pullDataUpdates();
    expect(result.success).toBe(true);
    expect(result.warning).toContain('aitriad-embeddings.local.json');
  });

  it('puts the local file back byte for byte when git refuses the update', async () => {
    write(hoisted.dataRoot, '.git/hooks/pre-rebase', '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(hoisted.dataRoot, '.git/hooks/pre-rebase'), 0o755);
    const before = folderState();
    expect((await pullDataUpdates()).success).toBe(false);
    expect(folderState()).toBe(before);
  });

  it('stops when a file is saved while the vectors are being calculated', async () => {
    let savedState = '';
    hoisted.embed = async (items) => {
      write(hoisted.dataRoot, CAMP, camp({ 'acc-1': 'saved meanwhile', 'acc-2': 'second', 'acc-3': 'brand new' }));
      savedState = folderState();
      return fakeModel(items);
    };
    const result = await pullDataUpdates();
    expect(result.success).toBe(false);
    expect(result.message).toContain('saved while the update was being prepared');
    expect(folderState()).toBe(savedState);
  });

  it('changes nothing, this file included, when another file clashes', async () => {
    publish({ [CAMP]: camp({ 'acc-1': 'theirs', 'acc-2': 'second' }) });
    expect(await update()).toEqual(refused(CAMP));
  });
});
