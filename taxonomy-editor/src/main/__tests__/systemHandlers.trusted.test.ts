// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/969 (Security p/129#21): every system handler goes through trustedHandle. Registers the real
 * handlers against a mocked ipcMain and drives EACH registered channel with an untrusted sender; none
 * may run its body. Also pins that a handler added later without trustedHandle is caught.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  listeners: new Map<string, Set<(...a: unknown[]) => void>>(),
}));
const shellOpen = vi.hoisted(() => vi.fn());
const clipWrite = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); },
    on: (ch: string, fn: (...a: unknown[]) => void) => { (h.listeners.get(ch) ?? h.listeners.set(ch, new Set()).get(ch)!).add(fn); },
    removeListener: (ch: string, fn: (...a: unknown[]) => void) => { h.listeners.get(ch)?.delete(fn); },
  },
  shell: { openExternal: shellOpen, openPath: vi.fn() },
  clipboard: { writeText: clipWrite },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../fileIO.js', () => ({
  PROJECT_ROOT: process.cwd(),
  getDataRootPath: () => process.cwd(),
  writeJsonFileAtomic: vi.fn(),
}));

import { registerSystemHandlers } from '../ipc/systemHandlers.js';
import { trustTestPages, trustedEvent } from './trustedTestUtil.js';
import { awaitTrustedReply, trustedOn } from '../ipc/trustedHandle.js';

const untrusted = [
  { name: 'a web page', event: { senderFrame: { url: 'https://evil.example/', parent: null } } },
  { name: 'a null senderFrame', event: { senderFrame: null } },
  { name: 'a subframe of our page', event: { senderFrame: { url: trustedEvent().senderFrame.url, parent: {} } } },
  { name: 'about:blank', event: { senderFrame: { url: 'about:blank', parent: null } } },
  { name: 'no senderFrame at all', event: {} },
];

beforeEach(() => {
  h.handlers.clear();
  shellOpen.mockClear();
  clipWrite.mockClear();
  trustTestPages();
  registerSystemHandlers();
});

describe('every system handler refuses an untrusted sender (t/969)', () => {
  it('registers the 14 system channels, so a new one cannot slip in unnoticed', () => {
    expect([...h.handlers.keys()].sort()).toEqual([
      'capture-screenshot', 'clipboard-write-text', 'document-extraction-available', 'list-ps-prompts',
      'open-external', 'open-file', 'pick-directory', 'pick-document-by-path', 'pick-document-file',
      'read-ps-prompt', 'read-research-file', 'report-error', 'submit-feedback', 'write-research-file',
    ]);
  });

  it.each(untrusted)('refuses all of them from $name before any body runs', ({ event }) => {
    for (const [channel, fn] of h.handlers) {
      expect(() => fn(event, 'https://example.com', 'x'), channel).toThrow(/did not come from this app/);
    }
    expect(shellOpen).not.toHaveBeenCalled();
    expect(clipWrite).not.toHaveBeenCalled();
  });

  it('refuses everything when trusted pages were never configured (fails closed)', async () => {
    vi.resetModules();
    const fresh = await import('../ipc/trustedHandle.js');
    expect(() => fresh.assertTrustedSender(trustedEvent(), 'open-external')).toThrow(/did not come from this app/);
  });

  it('lets the app\'s own page through to the handler', () => {
    const fn = h.handlers.get('clipboard-write-text')!;
    fn(trustedEvent(), 'hello');
    expect(clipWrite).toHaveBeenCalledWith('hello');
  });

  it('systemHandlers.ts has no raw ipcMain.handle left (source check)', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../ipc/systemHandlers.ts'), 'utf8');
    expect(src).not.toMatch(/ipcMain\.handle\(/);
  });
});

// t/995 (Security p/129#21): every channel in the main process goes through the guard. A raw
// `ipcMain.handle(` or `ipcMain.on(` anywhere but the wrapper fails here, so a new handler written
// the old way is caught.
const MAIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : sources(p);
    return /\.(ts|cts)$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

/** True if the source uses the identifier ipcMain anywhere except on import lines. */
function usesIpcMain(src: string): boolean {
  return /\bipcMain\b/.test(src.split('\n').filter(l => !/^\s*import\b/.test(l)).join('\n'));
}

describe('the static scan predicate (t/1039)', () => {
  it.each([
    ["ipcMain.addListener('c', fn);"],
    ["ipcMain.handleOnce('c', fn);"],
    ["ipcMain.removeHandler('c');"],
    ["ipcMain.once('c', fn);"],
    ["ipcMain.prependListener('c', fn);"],
    ["const { handle } = ipcMain;"],
    ["const reg = ipcMain; reg.handle('c', fn);"],
  ])('flags %s', (line) => {
    expect(usesIpcMain(`import { ipcMain } from 'electron';\n${line}\n`)).toBe(true);
  });

  it('does not flag a bare import, or the guarded wrappers', () => {
    expect(usesIpcMain("import { ipcMain, app } from 'electron';\n")).toBe(false);
    expect(usesIpcMain("trustedHandle('c', fn);\ntrustedOn('c', fn);\n")).toBe(false);
  });
});

describe('no raw ipcMain registration outside the wrapper (t/995, static scan of src/main)', () => {
  const files = sources(MAIN_DIR).filter(f => path.basename(f) !== 'trustedHandle.ts');

  it('scans the main-process sources (guard against an empty scan)', () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.some(f => f.endsWith(`${path.sep}systemHandlers.ts`))).toBe(true);
    expect(files.some(f => f.endsWith(`${path.sep}taxonomyHandlers.ts`))).toBe(true);
  });

  it('does not use ipcMain at all outside the wrapper, apart from the import (handle, on, once, addListener, aliases)', () => {
    const offenders = files
      .filter(f => usesIpcMain(fs.readFileSync(f, 'utf8')))
      .map(f => path.relative(MAIN_DIR, f).split(path.sep).join('/'));
    expect(offenders).toEqual([]);
  });
});

describe('trustedOn: the one-way channels drop an untrusted sender (t/1039, Quality p/240#54)', () => {
  // forward-flight-event, request-re-extract-claims, set-unload-reason, diagnostics-state-update and
  // focus-node-in-main all register through trustedOn; this drives the wrapper they share.
  const register = (): { listener: () => void; calls: unknown[][] } => {
    h.listeners.clear();
    const calls: unknown[][] = [];
    trustedOn('one-way-test', (...a: unknown[]) => { calls.push(a); });
    const listener = [...h.listeners.get('one-way-test')!][0] as () => void;
    return { listener, calls };
  };

  beforeEach(() => { trustTestPages(); });

  it('runs the listener for a trusted sender and passes the payload through', () => {
    const { listener, calls } = register();
    (listener as unknown as (e: unknown, p: unknown) => void)(trustedEvent(), { x: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ x: 1 });
  });

  it.each(untrusted)('drops a message from $name without running the listener', ({ event }) => {
    const { listener, calls } = register();
    expect(() => (listener as unknown as (e: unknown, p: unknown) => void)(event, { x: 1 })).not.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('drops everything when trusted pages were never configured', async () => {
    vi.resetModules();
    const fresh = await import('../ipc/trustedHandle.js');
    const calls: unknown[] = [];
    h.listeners.clear();
    fresh.trustedOn('one-way-test', () => { calls.push(1); });
    const listener = [...h.listeners.get('one-way-test')!][0] as unknown as (e: unknown) => void;
    listener(trustedEvent());
    expect(calls).toHaveLength(0);
  });
});

describe('awaitTrustedReply: the dump-result reply is guarded (t/995, Security p/129#25)', () => {
  const MAIN_WC = { id: 'main-window' };
  const OTHER_WC = { id: 'other-window' };
  const emit = (sender: unknown, event: Record<string, unknown>, payload: unknown) => {
    for (const fn of [...(h.listeners.get('dump-result') ?? [])]) fn({ sender, ...event }, payload);
  };
  const trustedFrame = () => trustedEvent();

  beforeEach(() => { h.listeners.clear(); vi.useFakeTimers(); trustTestPages(); });
  afterEach(() => { vi.useRealTimers(); });

  it('resolves with the payload from the expected window on a trusted frame, and removes its listener', async () => {
    const p = awaitTrustedReply<{ filePath: string }>('dump-result', MAIN_WC as never, 10_000, 'timed out');
    emit(MAIN_WC, trustedFrame(), { filePath: 'x.jsonl' });
    await expect(p).resolves.toEqual({ filePath: 'x.jsonl' });
    expect(h.listeners.get('dump-result')?.size).toBe(0);
  });

  it('ignores a reply from another window and keeps waiting for the real one', async () => {
    const p = awaitTrustedReply<{ filePath: string }>('dump-result', MAIN_WC as never, 10_000, 'timed out');
    emit(OTHER_WC, trustedFrame(), { filePath: 'evil.jsonl' });
    expect(h.listeners.get('dump-result')?.size).toBe(1); // still waiting, not consumed
    emit(MAIN_WC, trustedFrame(), { filePath: 'real.jsonl' });
    await expect(p).resolves.toEqual({ filePath: 'real.jsonl' });
  });

  it('ignores a reply from the expected window if the frame is not our own page (web page, subframe, null)', async () => {
    const p = awaitTrustedReply<{ filePath: string }>('dump-result', MAIN_WC as never, 10_000, 'timed out');
    emit(MAIN_WC, { senderFrame: { url: 'https://evil.example/', parent: null } }, { filePath: 'a' });
    emit(MAIN_WC, { senderFrame: { url: trustedEvent().senderFrame.url, parent: {} } }, { filePath: 'b' });
    emit(MAIN_WC, { senderFrame: null }, { filePath: 'c' });
    expect(h.listeners.get('dump-result')?.size).toBe(1);
    emit(MAIN_WC, trustedFrame(), { filePath: 'ok' });
    await expect(p).resolves.toEqual({ filePath: 'ok' });
  });

  it('rejects with the given message on timeout and removes its listener', async () => {
    const p = awaitTrustedReply('dump-result', MAIN_WC as never, 10_000, 'Dump request timed out');
    const assertion = expect(p).rejects.toThrow('Dump request timed out');
    await vi.advanceTimersByTimeAsync(10_001);
    await assertion;
    expect(h.listeners.get('dump-result')?.size).toBe(0);
  });
});
