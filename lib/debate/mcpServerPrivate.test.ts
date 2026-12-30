// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The load_debate tool's output is read by an AI: no private answers (t/3770#2) and no deleted text (t/2471).
// aipack-exempt: resolveDataRoot is mocked to a temporary folder, so no AI data is read.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterAll } from 'vitest';

type Handler = (args: { id: string }) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
const { tools, dataRoot } = vi.hoisted(() => ({ tools: new Map<string, unknown>(), dataRoot: { dir: '' } }));

vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: class {
    tool(name: string, ...rest: unknown[]): void { tools.set(name, rest[rest.length - 1]); }
    async connect(): Promise<void> {}
  },
}));
vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({ StdioServerTransport: class {} }));
vi.mock('./taxonomyLoader.js', async importOriginal => {
  const nodeFs = await import('node:fs');
  const nodeOs = await import('node:os');
  const nodePath = await import('node:path');
  dataRoot.dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'mcp-private-'));
  return { ...(await importOriginal<object>()), resolveDataRoot: () => dataRoot.dir };
});

afterAll(() => { fs.rmSync(dataRoot.dir, { recursive: true, force: true }); });

describe('load_debate output', () => {
  it('holds neither author_private nor restore_point, and leaves the file as it was', async () => {
    await import('./mcp-server.js');
    const file = path.join(dataRoot.dir, 'debates', 'debate-d1.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const saved = JSON.stringify({ id: 'd1', title: 'T', transcript: [], author_private: { fixed: 'ZZPRIVATE' }, restore_point: { text: 'ZZDELETED' },
      draft_test: { agenda: ['P1'], parts: [{ id: 'P1', problems: [{ id: 'X1', answer: { kind: 'kept', reply: 'ZZREPLY' } }] }] } });
    fs.writeFileSync(file, saved);

    const result = await (tools.get('load_debate') as Handler)({ id: 'd1' });

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('"title": "T"');
    expect(result.content[0].text).not.toMatch(/ZZPRIVATE|ZZDELETED|ZZREPLY|author_private|restore_point/);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
  });
});
