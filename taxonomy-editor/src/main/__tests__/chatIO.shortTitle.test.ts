// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2537 (t/2491): listChatSessions passes short_title / title_provenance / title_model (and chat_model)
 * through only when present and well-typed; an old chat's summary is unchanged.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';

const tmpDir = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fsr = require('fs') as typeof import('fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const osr = require('os') as typeof import('os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pr = require('path') as typeof import('path');
  return fsr.mkdtempSync(pr.join(osr.tmpdir(), 'chatIO-short-title-'));
});

vi.mock('../fileIO.js', () => ({
  resolveDataPath: (sub: string) => path.join(tmpDir, sub),
}));

import { listChatSessions } from '../chatIO.js';

const CHATS_DIR = path.join(tmpDir, 'chats');

function writeSession(id: string, extra: Record<string, unknown>): void {
  fs.writeFileSync(
    path.join(CHATS_DIR, `chat-${id}.json`),
    JSON.stringify({ id, title: `Topic ${id}`, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', mode: 'chat', pover: 'acc', ...extra }),
    'utf-8',
  );
}

beforeAll(() => { fs.mkdirSync(CHATS_DIR, { recursive: true }); });
afterAll(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

describe('listChatSessions — short title fields (t/2537)', () => {
  it('passes short_title, title_provenance, title_model and chat_model through', () => {
    writeSession('new', { chat_model: 'm1', short_title: 'Short', title_provenance: 'ai-drafted', title_model: 'm2' });
    const s = listChatSessions().find(x => x.id === 'new')!;
    expect(s).toMatchObject({ chat_model: 'm1', short_title: 'Short', title_provenance: 'ai-drafted', title_model: 'm2' });
  });

  it('leaves an old chat summary without the new keys', () => {
    writeSession('old', {});
    const s = listChatSessions().find(x => x.id === 'old')!;
    expect(Object.keys(s).sort()).toEqual(['created_at', 'id', 'mode', 'pover', 'title', 'updated_at']);
  });

  it('drops wrongly-typed values and unknown provenance', () => {
    writeSession('bad', { short_title: 5, title_provenance: 'robot', title_model: {} });
    const s = listChatSessions().find(x => x.id === 'bad')!;
    expect(s).not.toHaveProperty('short_title');
    expect(s).not.toHaveProperty('title_provenance');
    expect(s).not.toHaveProperty('title_model');
  });
});
