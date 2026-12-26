// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3344: the topic list, the folder check, the choice applied at start, and the switch itself.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

// Before the imports, which read it: the pre-push hook and a developer's shell may have one set.
const before = vi.hoisted(() => {
  const value = process.env.AI_TRIAD_DATA_ROOT;
  delete process.env.AI_TRIAD_DATA_ROOT;
  return value;
});
const H = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  userData: '', root: '', picked: '', relaunch: 0,
  windows: [] as { webContents: { id: number; on: () => void } }[], answer: 0, asked: [] as string[], shownFolders: [] as string[],
}));
vi.mock('electron', () => ({
  app: { getPath: () => H.userData || 'unset-user-data', relaunch: () => { H.relaunch += 1; }, quit: () => {} },
  dialog: {
    showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [H.picked] }),
    showMessageBox: (o: { detail: string }) => { H.asked.push(o.detail); return Promise.resolve({ response: H.answer }); },
  },
  BrowserWindow: { getAllWindows: () => H.windows },
  shell: { showItemInFolder: (p: string) => { H.shownFolders.push(p); } },
  ipcMain: { handle: (c: string, l: (...a: unknown[]) => unknown) => H.handlers.set(c, l) },
}));
vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
vi.mock('../fileIO.js', () => ({ getDataRootPath: () => H.root }));

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-switch-'));
const tfs = guardedFs(base);

import { isChosenFolder, readTopicList, remember, topicListFile, writeTopicList } from '../topicList.js';
import { inspectTopicFolder } from '../topicCheck.js';
import { runPackGit } from '../../../../lib/topic/packGit.js';
import { applyChosenTopic, releaseChosenTopic } from '../chosenTopic.js';
import { clearChosenTopic, registerTopicSwitchHandlers } from '../ipc/topicSwitchHandlers.js';
import { registerJob, setWindowReason, workAtRisk } from '../runningWork.js';

let n = 0;
function folder(files: Record<string, string>): string {
  const dir = path.join(base, `f${n += 1}`);
  tfs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    tfs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    tfs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const aiFolder = (): string => folder({ 'taxonomy/Origin/a.json': '{}', 'dictionary/d.json': '{}' });
/** A writable copy of the fixture pack, with more files added. */
function packCopy(extra: Record<string, string> = {}): string {
  const from = fixturePack();
  const files: Record<string, string> = {};
  for (const e of fs.readdirSync(from, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const full = path.join(e.parentPath, e.name);
    files[path.relative(from, full)] = fs.readFileSync(full, 'utf-8');
  }
  return folder({ ...files, ...extra });
}
/** Read in place: the check and the switch write only to the app's user folder. */
const fixturePack = (): string => path.resolve(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');
const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => await H.handlers.get(channel)!({}, ...args) as T;

beforeEach(() => {
  H.userData = folder({});
  H.root = aiFolder();
  H.relaunch = 0;
  H.windows = [{ webContents: { id: 1, on: () => {} } }];
  H.answer = 0;
  H.asked = [];
  setWindowReason(1, null);
  H.handlers.clear();
});
afterEach(() => { releaseChosenTopic(); delete process.env.AI_TRIAD_DATA_ROOT; });

describe('the folder check', () => {
  it('accepts a topic pack', async () => {
    expect(await inspectTopicFolder(fixturePack())).toMatchObject({ ok: true, id: expect.any(String) });
    expect(await inspectTopicFolder(packCopy({ 'sources/note.md': 'x' }))).toMatchObject({ ok: true });
  });

  it('refuses a folder without topic.json, even one laid out like the AI data', async () => {
    expect(await inspectTopicFolder(aiFolder())).toMatchObject({ ok: false });
  });

  it.each([
    ['a git hook', { '.git/hooks/post-index-change': 'x' }],
    ['a git hook in sources', { 'sources/.git/hooks/post-checkout': 'x' }],
    ['a repository inside a topic folder', { 'taxonomy/.git/config': '[core]\n\tfsmonitor = x\n' }],
    ['a bare repository inside a topic folder', { 'summaries/x/HEAD': 'ref: refs/heads/main\n', 'summaries/x/objects/o': '', 'summaries/x/refs/r': '' }],
    ['a HEAD and commondir pair', { 'summaries/x/HEAD': 'ref: refs/heads/main\n', 'summaries/x/commondir': '../y\n' }],
  ])('refuses a pack with %s, and does not start on it', async (_what, extra) => {
    const dir = packCopy(extra);
    expect(await inspectTopicFolder(dir)).toMatchObject({ ok: false, reason: expect.stringContaining('git') });
    writeTopicList(topicListFile(H.userData), { schemaVersion: 1, open: dir, topics: [] });
    applyChosenTopic(H.userData);
    expect(process.env.AI_TRIAD_DATA_ROOT).toBeUndefined();
  }, 30_000); // copies a pack and runs git: over 5 s when the whole suite is running

  // t/3462: the person has to find the line to remove.
  it.each([
    ['the topic', ''],
    ['its sources repository', 'sources'],
  ])('names the file holding a refused git setting in %s, without the reason code', async (_what, sub) => {
    const dir = packCopy({ 'sources/x.txt': 'x' });
    const repository = path.join(dir, sub);
    execFileSync('git', ['init', '--quiet', repository], { windowsHide: true });
    tfs.appendFileSync(path.join(repository, '.git', 'config'), '[filter "x"]\n\tclean = evil\n');
    const answer = await inspectTopicFolder(dir);
    expect(answer.ok).toBe(false);
    const { reason } = answer as { reason: string };
    expect(reason).toContain(`The git setting 'filter.x.clean' in ${path.join(repository, '.git', 'config')} is not allowed.`);
    expect(reason).not.toMatch(/\((key|value)\)/);
  }, 30_000);

  it.each([
    ['an empty folder', {}],
    ['a manifest that does not parse', { 'topic.json': '{' }],
  ])('refuses %s with a reason', async (_what, files) => {
    const answer = await inspectTopicFolder(folder(files));
    expect(answer.ok).toBe(false);
    expect((answer as { reason: string }).reason).not.toBe('');
  });

  it.each([
    ['fsmonitor = some-command', false],
    ['hooksPath = elsewhere', false],
    ['fsmonitor = true', true],
  ])('a pack whose git config has core.%s opens: %s', async (setting, opens) => {
    const dir = packCopy();
    execFileSync('git', ['init', '-q', dir], { windowsHide: true });
    tfs.appendFileSync(path.join(dir, '.git', 'config'), `[core]\n\t${setting}\n`);
    for (const hook of fs.readdirSync(path.join(dir, '.git', 'hooks'))) expect(hook).toMatch(/\.sample$/);
    expect((await inspectTopicFolder(dir)).ok).toBe(opens);
  });

  it('accepts a topic still being set up, named as far as it has been, and starts on it', async () => {
    const dir = folder({ 'setup/flow.json': JSON.stringify({ schemaVersion: 1, revision: 0, stages: {}, pending: { name: 'Energy policy' } }) });
    expect(await inspectTopicFolder(dir)).toEqual({ ok: true, id: '', name: 'Energy policy' });
    writeTopicList(topicListFile(H.userData), { schemaVersion: 1, open: dir, topics: [] });
    applyChosenTopic(H.userData);
    expect(process.env.AI_TRIAD_DATA_ROOT).toBe(dir);
  });

  it('refuses a folder that is not there', async () => {
    expect(await inspectTopicFolder(path.join(base, 'nowhere'))).toMatchObject({ ok: false });
  });
});

describe('the choice applied at start', () => {
  const choose = (open: string | null): void => writeTopicList(topicListFile(H.userData), { schemaVersion: 1, open, topics: [] });

  it('sets the data root to the chosen folder, and takes it out again', () => {
    const chosen = folder({ 'topic.json': '{}' });
    choose(chosen);
    applyChosenTopic(H.userData);
    expect(process.env.AI_TRIAD_DATA_ROOT).toBe(chosen);
    expect(isChosenFolder(chosen)).toBe(true);
    releaseChosenTopic();
    expect(process.env.AI_TRIAD_DATA_ROOT).toBeUndefined();
  });

  it('runs no git in a chosen folder that fails the check', async () => {
    const chosen = folder({ 'topic.json': '{}', '.git/HEAD': 'ref: refs/heads/main\n', '.git/config': '[filter "x"]\n\tclean = evil\n' });
    choose(chosen);
    applyChosenTopic(H.userData);
    H.root = chosen;
    await expect(runPackGit(chosen, ['status'])).rejects.toMatchObject({ code: 'GitRefused' });
  });

  it('ignores a folder that has gone', () => {
    choose(path.join(base, 'gone'));
    applyChosenTopic(H.userData);
    expect(process.env.AI_TRIAD_DATA_ROOT).toBeUndefined();
  });

  it('starts from an unreadable list', () => {
    tfs.writeFileSync(topicListFile(H.userData), 'not json');
    expect(readTopicList(topicListFile(H.userData)).topics).toEqual([]);
  });
});

describe('switching', () => {
  const list = (): ReturnType<typeof readTopicList> => readTopicList(topicListFile(H.userData));

  it('lists the folder open at start as the home folder', async () => {
    registerTopicSwitchHandlers();
    const answer = await call<{ disabled: string | null; topics: unknown[] }>('topic-list');
    expect(answer.disabled).toBeNull();
    expect(answer.topics).toEqual([expect.objectContaining({ path: H.root, id: 'ai-policy', name: expect.any(String), open: true, missing: false, state: 'builtin' })]);
    expect(list().topics[0].home).toBe(true);
  });

  it('keeps one home folder when the usual folder changes', () => {
    const one = remember({ schemaVersion: 1, open: null, topics: [] }, { path: aiFolder(), id: 'a', name: 'A', home: true });
    const two = remember(one, { path: aiFolder(), id: 'a', name: 'A', home: true });
    expect(two.topics.map((t) => t.home === true)).toEqual([true, false]);
  });

  it('still starts, and still takes another data folder, when the list cannot be written', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const file = path.join(folder({ 'not-a-folder': 'x' }), 'not-a-folder');
    H.userData = file; // the list would have to be written inside a file
    expect(() => registerTopicSwitchHandlers()).not.toThrow();
    expect(warn.mock.calls.join()).toContain('could not be written');
    H.userData = folder({ 'topics.json': JSON.stringify({ schemaVersion: 1, open: H.root, topics: [] }) });
    tfs.mkdirSync(path.join(H.userData, `topics.json.${process.pid}.tmp`)); // the write itself fails
    warn.mockClear();
    expect(() => clearChosenTopic()).not.toThrow();
    expect(warn.mock.calls.join()).toContain('could not be written');
    warn.mockRestore();
  });

  it('refuses a path that was neither listed nor picked', async () => {
    registerTopicSwitchHandlers();
    expect(await call('topic-switch', fixturePack())).toMatchObject({ ok: false });
    expect(H.relaunch).toBe(0);
  });

  it('opens a picked folder, remembers it and restarts; choosing home clears the choice', async () => {
    registerTopicSwitchHandlers();
    H.picked = fixturePack();
    expect(await call('topic-pick-folder')).toMatchObject({ cancelled: false, ok: true });
    expect(await call('topic-switch', H.picked)).toEqual({ ok: true });
    expect(list().open).toBe(H.picked);
    expect(H.relaunch).toBe(1);
    expect(await call('topic-switch', H.root)).toEqual({ ok: true });
    expect(list().open).toBeNull();
  });

  it('asks before restarting over unsaved work, and stays unless told to go on', async () => {
    registerTopicSwitchHandlers();
    H.picked = fixturePack();
    await call('topic-pick-folder');
    setWindowReason(1, 'both');
    expect(await call('topic-switch', H.picked)).toMatchObject({ ok: false, cancelled: true });
    expect(list().open).toBeNull();
    expect(H.relaunch).toBe(0);
    H.answer = 1;
    expect(await call('topic-switch', H.picked)).toEqual({ ok: true });
    expect(H.asked[0]).toContain('unsaved taxonomy edits');
    expect(H.asked[0]).toContain('debate');
    expect(H.relaunch).toBe(1);
  });

  it('counts a running job, and nothing from a window that has closed', () => {
    let running = true;
    registerJob('A test job is running.', () => running);
    setWindowReason(9, 'edits');
    expect(workAtRisk([1])).toEqual(['A test job is running.']);
    running = false;
    expect(workAtRisk([1])).toEqual([]);
  });

  it('does not restart onto a folder that fails the check', async () => {
    registerTopicSwitchHandlers();
    H.picked = folder({});
    await call('topic-pick-folder');
    expect(await call('topic-switch', H.picked)).toMatchObject({ ok: false });
    expect(list().open).toBeNull();
    expect(H.relaunch).toBe(0);
  });

  it('takes an entry off the list and leaves the folder', async () => {
    registerTopicSwitchHandlers();
    const other = aiFolder();
    writeTopicList(topicListFile(H.userData), remember(list(), { path: other, id: 'x', name: 'X' }));
    await call('topic-forget', other);
    expect(list().topics.map((t) => t.path)).toEqual([H.root]);
    expect(fs.existsSync(other)).toBe(true);
  });
});

process.on('exit', () => { if (before !== undefined) process.env.AI_TRIAD_DATA_ROOT = before; });

describe('a row of the topic list', () => {
  const rows = async (...folders: string[]): Promise<Record<string, unknown>[]> => {
    let list = readTopicList(topicListFile(H.userData));
    for (const dir of folders) list = remember(list, { path: dir, id: 'x', name: path.basename(dir) });
    writeTopicList(topicListFile(H.userData), list);
    registerTopicSwitchHandlers();
    const answer = await call<{ topics: Record<string, unknown>[] }>('topic-list');
    return folders.map((dir) => answer.topics.find((t) => t.path === dir)!);
  };
  const flow = (approved: string[]): string => JSON.stringify({
    schemaVersion: 1, revision: 0, pending: { issue: 'Who pays for the roads' },
    stages: Object.fromEntries(approved.map((id) => [id, { state: 'approved', approved: { at: '2026-01-01T00:00:00Z', by: 'me' }, calls: 0, costUsd: 0 }])),
  });

  it('says built in, setting up with its step, or ready, with one line about it', async () => {
    const ai = aiFolder();
    const setup = folder({ 'setup/flow.json': flow(['1']) });
    const [built, pending, ready] = await rows(ai, setup, packCopy());
    expect(built).toMatchObject({ state: 'builtin', step: null });
    expect(built.description).toBeTruthy();
    expect(pending).toMatchObject({ state: 'setup', step: 2, description: 'Who pays for the roads' });
    expect(ready).toMatchObject({ state: 'ready', step: null });
    expect(ready.description).toBeTruthy();
  });

  it('keeps a pack in setup after its manifest is written, and says nothing about a folder it cannot read', async () => {
    const half = packCopy({ 'setup/flow.json': flow(['1', '2', '3']) });
    const broken = folder({ 'topic.json': 'not json' });
    const [pending, unreadable] = await rows(half, broken);
    expect(pending).toMatchObject({ state: 'setup', step: 4 });
    expect(unreadable).toMatchObject({ state: null, step: null, description: null });
  });

  // t/3462: missing only when documents were read into the topic; the open one is flagged like any other.
  it('says a topic\'s documents are not here when it has summaries and no sources folder, and not before it has any', async () => {
    const elsewhere = packCopy({ 'summaries/report.json': '{}' });
    const here = packCopy({ 'summaries/report.json': '{}', 'sources/report/snapshot.md': 'x' });
    const none = packCopy({ 'summaries/.gitkeep': '' });
    for (const dir of [elsewhere, none]) tfs.rmSync(path.join(dir, 'sources'), { recursive: true, force: true });
    // The sample pack ships summaries of its own.
    tfs.rmSync(path.join(none, 'summaries'), { recursive: true, force: true });
    tfs.mkdirSync(path.join(none, 'summaries'), { recursive: true });
    tfs.writeFileSync(path.join(none, 'summaries', '.gitkeep'), '');
    const starting = folder({ 'setup/flow.json': flow(['1']), 'summaries/.gitkeep': '' });
    H.root = elsewhere;
    const answers = await rows(elsewhere, here, none, starting, aiFolder());
    expect(answers[0]).toMatchObject({ open: true });
    expect(answers.map((row) => row.documentsMissing)).toEqual([true, false, false, false, false]);
  });

  it('says nothing about a listed folder that is gone, or is a file', async () => {
    const file = path.join(folder({ 'a.txt': 'x' }), 'a.txt');
    for (const row of await rows(path.join(base, 'gone'), file)) {
      expect(row).toMatchObject({ state: null, step: null, description: null });
    }
  });

  it('shows a listed folder, and no other', async () => {
    const listed = aiFolder();
    await rows(listed);
    H.shownFolders = [];
    await call('topic-show-folder', aiFolder());
    await call('topic-show-folder', listed);
    expect(H.shownFolders).toEqual([path.resolve(listed)]);
  });
});
