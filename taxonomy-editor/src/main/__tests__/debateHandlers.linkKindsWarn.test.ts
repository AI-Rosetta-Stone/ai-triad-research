// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1884 (Quality p/19#104): registerDebateHandlers calls warnIfLinkKindsOff(), so the rollback switch
// GLOSSARY_LINK_KINDS=0 leaves a startup WARN, and an unset or on variable leaves none. The condition itself is
// pinned in glossaryLinkIpc.test.ts; this pins that the REAL registration reaches it (removing the call fails here).

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const records = vi.hoisted(() => [] as { level?: string; message?: string }[]);
const mockWriteFileSync = vi.hoisted(() => vi.fn());
const mockExistsSync = vi.hoisted(() => vi.fn(() => true));
const mockMkdirSync = vi.hoisted(() => vi.fn());
const mockReadFileSync = vi.hoisted(() => vi.fn(() => '{"id":"x"}'));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getFocusedWindow: vi.fn(() => null), fromWebContents: vi.fn(() => null), getAllWindows: vi.fn(() => []) },
  dialog: { showSaveDialog: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp'), getVersion: vi.fn(() => '1.0.0') },
  safeStorage: { isEncryptionAvailable: vi.fn(() => false), encryptString: vi.fn(), decryptString: vi.fn() },
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    existsSync: mockExistsSync,
    writeFileSync: mockWriteFileSync,
    mkdirSync: mockMkdirSync,
    readFileSync: mockReadFileSync,
    default: { ...actual, existsSync: mockExistsSync, writeFileSync: mockWriteFileSync, mkdirSync: mockMkdirSync, readFileSync: mockReadFileSync },
  };
});

vi.mock('../debateIO.js', () => ({
  listDebateSessions: vi.fn(),
  loadDebateSession: vi.fn(),
  saveDebateSession: vi.fn(),
  deleteDebateSession: vi.fn(),
  loadDebateComments: vi.fn(),
  saveDebateComments: vi.fn(),
}));

vi.mock('../debateExport.js', () => ({
  debateToText: vi.fn(),
  debateToMarkdown: vi.fn(),
  debateToPdf: vi.fn(),
  debateToPackage: vi.fn(),
}));

vi.mock('../fileIO.js', () => ({
  getDataRootPath: vi.fn(() => '/fake/data'),
  loadDataConfig: vi.fn(() => ({ taxonomy_dir: 'taxonomy' })),
  getSourcesDir: vi.fn(() => null),
}));

vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), generateText: vi.fn() }));
vi.mock('../ipcSchemas.js', () => ({
  VALID_POV: { parse: vi.fn() },
  NodeId: { parse: vi.fn() },
}));

vi.mock('../../../../lib/debate/errors.js', () => ({
  ActionableError: class ActionableError extends Error {
    constructor(args: { goal: string; problem: string; location: string; nextSteps: string[] }) {
      super(args.problem);
      this.name = 'ActionableError';
    }
  },
}));

vi.mock('../../../../lib/debate/persistence.js', () => ({ renameSyncWithRetry: vi.fn() }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn(() => ({ record: (e: { level?: string; message?: string }) => { records.push(e); } })) }));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.0-flash' }));


import { registerDebateHandlers } from '../ipc/debateHandlers.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js'; // t/2778: the handlers are registered with a topic

const KEY = 'GLOSSARY_LINK_KINDS';
const saved = process.env[KEY];
const offWarns = () => records.filter((r) => r.level === 'warn' && String(r.message).includes('GLOSSARY_LINK_KINDS is off'));

beforeEach(() => { vi.clearAllMocks(); records.length = 0; });
afterEach(() => { if (saved === undefined) delete process.env[KEY]; else process.env[KEY] = saved; });

describe('registerDebateHandlers startup WARN for the link-kinds rollback switch (t/1884)', () => {
  it('records the WARN when GLOSSARY_LINK_KINDS=0', () => {
    process.env[KEY] = '0';
    registerDebateHandlers(BUILTIN_AI_CONTEXT);
    expect(offWarns()).toHaveLength(1);
  });

  it.each([undefined, '1', 'true'])('records none when the variable is %j', (v) => {
    if (v === undefined) delete process.env[KEY]; else process.env[KEY] = v;
    registerDebateHandlers(BUILTIN_AI_CONTEXT);
    expect(offWarns()).toHaveLength(0);
  });
});
