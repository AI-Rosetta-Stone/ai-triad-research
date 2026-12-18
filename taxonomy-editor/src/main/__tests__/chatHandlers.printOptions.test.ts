// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2488 (TL p/112#286): the options main gives chatToPrintHtml. baseUrl is the renderer's communityServerUrl as sent; main has no constant and reads no
// config; without one, refs stay plain and ONE WARN is recorded; nodeTitle is built in main and a function the renderer might send is ignored.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { beforeEach, describe, expect, it, vi } from 'vitest';

const records = vi.hoisted(() => [] as { level?: string; message?: string }[]);
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, BrowserWindow: vi.fn(), dialog: { showSaveDialog: vi.fn() } }));
vi.mock('../chatIO.js', () => ({ listChatSessions: vi.fn(), loadChatSession: vi.fn(), saveChatSession: vi.fn(), deleteChatSession: vi.fn() }));
vi.mock('../fileIO.js', () => ({ readTaxonomyFileFor: vi.fn((_ctx: unknown, key: string) => (key === 'accelerationist' ? { nodes: [{ id: 'acc-desires-001', label: 'Abundance' }] } : { nodes: [] })) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: { level?: string; message?: string }) => { records.push(e); } }) }));

import { chatToPrintHtml, type ChatExportOptions } from '../../../../lib/chat/chatExportFormatters.js';
import { chatPrintOptions } from '../ipc/chatHandlers.js';

const base: ChatExportOptions = { title: 'T', mode: 'inform', pov: 'safetyist' };
const entry = { id: 'e', timestamp: '2026-12-17T10:00:00Z', speaker: 'ai', content: 'hi', taxonomy_refs: [{ node_id: 'acc-desires-001' }] };
beforeEach(() => { records.length = 0; });

describe('chatPrintOptions', () => {
  it('passes the renderer\'s baseUrl on, trimmed, and links the ref with its title from the taxonomy', () => {
    const html = chatToPrintHtml([entry], chatPrintOptions({ ...base, baseUrl: '  https://hosted.example/ ' }));
    expect(html).toContain('href="https://hosted.example/taxonomy/accelerationist/acc-desires-001"');
    expect(html).toContain('Abundance');
    expect(records).toEqual([]);
  });

  it('with no baseUrl (or a blank one) the ref is plain text with its title, and the WARN is recorded ONCE per run of the app', () => {
    const first = chatToPrintHtml([entry], chatPrintOptions({ ...base }));
    expect(first).not.toContain('href=');
    expect(first).toContain('Abundance');
    chatPrintOptions({ ...base, baseUrl: '   ' });
    chatPrintOptions({ ...base, baseUrl: undefined });
    const warns = records.filter(r => r.level === 'warn' && /no communityServerUrl/.test(r.message ?? ''));
    expect(warns).toHaveLength(1);
  });

  it('ignores a nodeTitle function from the caller and builds its own', () => {
    const o = chatPrintOptions({ ...base, baseUrl: 'https://h.example', nodeTitle: () => 'FROM RENDERER' });
    expect(o.nodeTitle?.('acc-desires-001')).toBe('Abundance');
  });

  it('does not change the options it was given', () => {
    const given: ChatExportOptions = { ...base, baseUrl: 'https://h.example' };
    chatPrintOptions(given);
    expect(given).toEqual({ ...base, baseUrl: 'https://h.example' });
  });
});
