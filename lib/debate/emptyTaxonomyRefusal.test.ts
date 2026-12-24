// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3165: the command line and the MCP server's start_debate, against a data folder with no
// taxonomy, refuse without creating an AI adapter.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createCLIAdapter: vi.fn(), tools: new Map<string, (params: unknown) => Promise<unknown>>() }));
vi.mock('./aiAdapter.js', async (importOriginal) => ({ ...await importOriginal<object>(), createCLIAdapter: mocks.createCLIAdapter }));
vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: class {
    tool(name: string, ...rest: unknown[]) { mocks.tools.set(name, rest.at(-1) as (params: unknown) => Promise<unknown>); }
    async connect() {}
  },
}));
vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({ StdioServerTransport: class {} }));

describe('a data folder with no taxonomy (t/3165)', () => {
  let empty: string;
  const argv = process.argv;
  beforeAll(() => { empty = fs.mkdtempSync(path.join(os.tmpdir(), 't3165-')); vi.stubEnv('AI_TRIAD_DATA_ROOT', empty); });
  afterAll(() => { process.argv = argv; vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(empty, { recursive: true, force: true }); });

  it('is refused by the MCP start_debate tool', async () => {
    await import('./mcp-server.js');
    const result = await mocks.tools.get('start_debate')!({ topic: 'Should the night rate end?' }) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('no taxonomy nodes for the seated camp(s)');
    expect(mocks.createCLIAdapter).not.toHaveBeenCalled();
  });

  it('is refused by the command line', async () => {
    const configPath = path.join(empty, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ topic: 'Should the night rate end?', outputDir: empty }));
    process.argv = [argv[0], 'cli.ts', '--config', configPath];
    let out = '';
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { out += String(line); });
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await import('./cli.js');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1), { timeout: 30_000 });
    expect(out).toContain('no taxonomy nodes for the seated camp(s)');
    expect(mocks.createCLIAdapter).not.toHaveBeenCalled();
  });
});
