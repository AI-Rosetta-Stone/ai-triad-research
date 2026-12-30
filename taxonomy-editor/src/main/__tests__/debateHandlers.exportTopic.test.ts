// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33, Q5 option 3): the desktop debate handlers are registered with the topic they serve, and every export format reads the
// debate with that topic's camps, never camps sent by the renderer. The renderer's own options (taxonomy refs, reasoning) still pass through.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  options: [] as { format: string; options: Record<string, unknown> | undefined }[],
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
  const writeFileSync = vi.fn();
  return { ...actual, writeFileSync, default: { ...actual, writeFileSync } };
});
vi.mock('../debateIO.js', () => ({ listDebateSessions: vi.fn(), loadDebateSession: vi.fn(), saveDebateSession: vi.fn(), deleteDebateSession: vi.fn(), loadDebateComments: vi.fn(), saveDebateComments: vi.fn() }));
vi.mock('../debateExport.js', () => ({
  debateToText: vi.fn((_s: unknown, o?: Record<string, unknown>) => { h.options.push({ format: 'text', options: o }); return 'text'; }),
  debateToMarkdown: vi.fn((_s: unknown, o?: Record<string, unknown>) => { h.options.push({ format: 'markdown', options: o }); return 'md'; }),
  debateToPdf: vi.fn(async (_s: unknown, o?: Record<string, unknown>) => { h.options.push({ format: 'pdf', options: o }); return Buffer.from('pdf'); }),
  debateToPackage: vi.fn(async (_s: unknown, o?: Record<string, unknown>) => { h.options.push({ format: 'package', options: o }); return new Uint8Array([1]); }),
}));
vi.mock('../fileIO.js', () => ({ getDataRootPath: vi.fn(() => '/fake/data'), loadDataConfig: vi.fn(() => ({ taxonomy_dir: 'taxonomy' })), getSourcesDir: vi.fn(() => null) }));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), generateText: vi.fn() }));
vi.mock('../ipcSchemas.js', () => ({ VALID_POV: { parse: vi.fn() }, NodeId: { parse: vi.fn() } }));
vi.mock('../../../../lib/debate/errors.js', () => ({ ActionableError: class ActionableError extends Error { constructor(a: { problem: string }) { super(a.problem); } } }));
vi.mock('../../../../lib/debate/persistence.js', () => ({ renameSyncWithRetry: vi.fn() }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn(() => ({ record: () => undefined })) }));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.0-flash' }));

import { registerDebateHandlers } from '../ipc/debateHandlers.js';
import type { TopicContext } from '../../../../lib/topic/index.js';

const orchard = { id: 'orchard-trade', campKeys: ['grower', 'broker', 'critic'], camps: [] } as unknown as TopicContext;
const run = (format: string, file: string, exportOptions: Record<string, unknown>): Promise<unknown> => {
  h.savePath = file;
  return h.handlers.get('export-debate-to-file')!({ sender: {} }, { id: 'd1', title: 'T', transcript: [] }, format, exportOptions) as Promise<unknown>;
};

beforeEach(() => { h.options = []; h.handlers.clear(); registerDebateHandlers(orchard); });

describe('export-debate-to-file reads the debate with the registered topic (t/2778)', () => {
  it.each([['markdown', '/out/d.md'], ['text', '/out/d.txt'], ['pdf', '/out/d.pdf'], ['package', '/out/d.zip']])('the %s exporter gets the registered topic as camps, with the renderer options kept', async (format, file) => {
    await run(format, file, { includeTaxonomyRefs: false, camps: { id: 'sent-by-renderer' } });
    expect(h.options[0].format).toBe(format);
    expect(h.options[0].options?.camps).toBe(orchard);
    expect(h.options[0].options?.includeTaxonomyRefs).toBe(false);
  });
});
