// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2471 (PI UX t/2470): a debate's `restore_point` holds the DELETED text and must never be exported. The REAL export-debate-to-file handler runs with a
// faked save dialog, file system and exporters; every format must write or pass on a session without the snapshot.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  written: [] as { path: string; data: unknown }[],
  exported: [] as { format: string; session: unknown }[],
  savePath: '',
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
  BrowserWindow: { getFocusedWindow: vi.fn(() => null), fromWebContents: vi.fn(() => ({})), getAllWindows: vi.fn(() => []) },
  dialog: { showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: h.savePath })) },
  app: { getPath: vi.fn(() => '/tmp'), getVersion: vi.fn(() => '1.0.0') },
  safeStorage: { isEncryptionAvailable: vi.fn(() => false), encryptString: vi.fn(), decryptString: vi.fn() },
}));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const writeFileSync = vi.fn((p: string, data: unknown) => { h.written.push({ path: p, data }); });
  return { ...actual, writeFileSync, default: { ...actual, writeFileSync } };
});
vi.mock('../debateIO.js', () => ({ listDebateSessions: vi.fn(), loadDebateSession: vi.fn(), saveDebateSession: vi.fn(), deleteDebateSession: vi.fn(), loadDebateComments: vi.fn(), saveDebateComments: vi.fn() }));
vi.mock('../debateExport.js', () => ({
  debateToText: vi.fn((s: unknown) => { h.exported.push({ format: 'text', session: s }); return 'text'; }),
  debateToMarkdown: vi.fn((s: unknown) => { h.exported.push({ format: 'markdown', session: s }); return 'md'; }),
  debateToPdf: vi.fn(async (s: unknown) => { h.exported.push({ format: 'pdf', session: s }); return Buffer.from('pdf'); }),
  debateToPackage: vi.fn(async (s: unknown) => { h.exported.push({ format: 'package', session: s }); return new Uint8Array([1]); }),
}));
vi.mock('../fileIO.js', () => ({ getDataRootPath: vi.fn(() => '/fake/data'), loadDataConfig: vi.fn(() => ({ taxonomy_dir: 'taxonomy' })), getSourcesDir: vi.fn(() => null) }));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), generateText: vi.fn() }));
vi.mock('../ipcSchemas.js', () => ({ VALID_POV: { parse: vi.fn() }, NodeId: { parse: vi.fn() } }));
vi.mock('../../../../lib/debate/errors.js', () => ({ ActionableError: class ActionableError extends Error { constructor(a: { problem: string }) { super(a.problem); } } }));
vi.mock('../../../../lib/debate/persistence.js', () => ({ renameSyncWithRetry: vi.fn() }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn(() => ({ record: () => undefined })) }));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.0-flash' }));

import { registerDebateHandlers } from '../ipc/debateHandlers.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js'; // t/2778: the handlers are registered with a topic

const SECRET = 'DELETED-TEXT-the-user-removed-this';
const session = (): Record<string, unknown> => ({
  id: 'd1', title: 'A debate', transcript: [{ id: 's1', type: 'statement', speaker: 'a', content: 'kept text' }],
  restore_point: { saved_at: 'x', transcript: [{ id: 's0', type: 'statement', speaker: 'a', content: SECRET }] },
});
const run = (format: string | undefined, file: string, s: unknown = session()): Promise<unknown> => {
  h.savePath = file;
  return h.handlers.get('export-debate-to-file')!({ sender: {} }, s, format, {}) as Promise<unknown>;
};

beforeEach(() => { h.written = []; h.exported = []; h.handlers.clear(); registerDebateHandlers(BUILTIN_AI_CONTEXT); });

describe('export-debate-to-file never exports the restore point', () => {
  it('the JSON file has no snapshot key and none of its text, but keeps the live transcript', async () => {
    await run('json', '/out/d.json');
    const text = String(h.written[0].data);
    expect(text).not.toContain('restore_point');
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).transcript[0].content).toBe('kept text');
  });

  it.each([['markdown', '/out/d.md'], ['text', '/out/d.txt'], ['pdf', '/out/d.pdf'], ['package', '/out/d.zip']])('the %s exporter is given a session without it', async (format, file) => {
    await run(format, file);
    expect(h.exported).toHaveLength(1);
    expect(h.exported[0].session).not.toHaveProperty('restore_point');
    expect(JSON.stringify(h.exported[0].session)).not.toContain(SECRET);
  });

  it('does not change the caller\'s session (the app keeps its restore point)', async () => {
    const s = session();
    await run('json', '/out/d.json', s);
    expect(s.restore_point).toBeDefined();
  });

  it('a debate without a restore point exports as before', async () => {
    const s = { id: 'd2', title: 'Plain', transcript: [] };
    await run('json', '/out/p.json', s);
    expect(JSON.parse(String(h.written[0].data))).toEqual(s);
  });
});
