// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3121 item 4: with a second pack served, the handlers and helpers that name camps take that pack's camps.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), on: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: {}, shell: {}, net: {}, safeStorage: {},
}));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeEmbeddings: vi.fn(async () => []), computeQueryEmbedding: vi.fn(async () => []) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));

const PACK_A = path.join(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');
type Handler = (...args: unknown[]) => unknown;
let root: string;
let h: Record<string, Handler>;

function copyTree(from: string, to: string): void {
  guardedFs(root).mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) copyTree(path.join(from, e.name), path.join(to, e.name));
    else guardedFs(root).copyFileSync(path.join(from, e.name), path.join(to, e.name));
  }
}
const readPack = (file: string) => JSON.parse(fs.readFileSync(path.join(root, 'taxonomy/data', file), 'utf-8')) as {
  nodes: { id: string; label: string; debate_refs?: string[]; graph_attributes?: { steelman_vulnerability?: Record<string, string> } }[];
};

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'served-camps-'));
  copyTree(PACK_A, root);
  vi.stubEnv('AI_TRIAD_DATA_ROOT', root);
  const { ipcMain } = await import('electron');
  const { chooseServedTopic } = await import('../servedTopic.js');
  const { ctx } = await chooseServedTopic(root);
  (await import('../ipc/taxonomyHandlers.js')).registerTaxonomyHandlers(ctx);
  (await import('../ipc/debateHandlers.js')).registerDebateHandlers(ctx);
  h = Object.fromEntries((ipcMain.handle as unknown as { mock: { calls: [string, Handler][] } }).mock.calls);
});
afterAll(() => { vi.unstubAllEnvs(); guardedFs(root).rmSync(root, { recursive: true, force: true }); });

describe("the served pack's camps (t/3121)", () => {
  it('saves a camp file from the page and refuses an AI camp', () => {
    const file = readPack('steward-camp.json');
    file.nodes[0].label = 'Saved from the page';
    h['save-taxonomy-file']({ sender: {} }, 'steward', file);
    expect(readPack('steward-camp.json').nodes[0].label).toBe('Saved from the page');
    expect(() => h['save-taxonomy-file']({ sender: {} }, 'accelerationist', file)).toThrow(/Invalid POV/);
  });

  it("harvests into the pack's camp files", async () => {
    const id = readPack('steward-camp.json').nodes[0].id;
    await h['harvest-add-debate-ref'](null, id, 'debate-1');
    await h['harvest-update-steelman'](null, id, 'builder', 'A steelman');
    const node = readPack('steward-camp.json').nodes[0];
    expect(node.debate_refs).toContain('debate-1');
    expect(node.graph_attributes?.steelman_vulnerability?.from_builder).toBe('A steelman');
    await expect(Promise.resolve(h['harvest-update-steelman'](null, id, 'safetyist', 'x'))).rejects.toThrow();
  });

  it("recounts policy members over the pack's files", async () => {
    const registry = path.join(root, 'taxonomy/data/policy_actions.json');
    guardedFs(root).writeFileSync(registry, JSON.stringify({ policies: [{ id: 'pol-001', member_count: 0 }] }));
    await expect(Promise.resolve(h['recount-policy-members'](null, ['pol-001']))).resolves.toMatchObject({ status: expect.stringMatching(/written|unchanged/) });
  });

  it('titles chat references from the pack, and filters organizations by its camps', async () => {
    const { chatPrintOptions } = await import('../ipc/chatHandlers.js');
    const node = readPack('builder.json').nodes[0];
    expect(chatPrintOptions({ baseUrl: 'https://x.example' } as never).nodeTitle?.(node.id)).toBe(node.label);
    const { isPov } = await import('../organizations.js');
    expect([isPov('builder'), isPov('accelerationist')]).toEqual([true, false]);
  });

  it("accepts a node id with a pack's camp prefix of up to 6 letters", async () => {
    const { NodeId } = await import('../ipcSchemas.js');
    expect(['ab-beliefs-001', 'stward-beliefs-001'].map((id) => NodeId.safeParse(id).success)).toEqual([true, true]);
    expect(NodeId.safeParse('toolong-beliefs-001').success).toBe(false);
  });

  it("labels a chat export with the pack's camp and links nothing", async () => {
    const { chatPrintOptions, chatTopicOptions } = await import('../ipc/chatHandlers.js');
    const { chatToMarkdown, chatToPrintHtml } = await import('../../../../lib/chat/chatExportFormatters.js');
    const node = readPack('builder.json').nodes[0];
    const options = { baseUrl: 'https://x.example', pov: 'builder', title: 't', mode: 'brainstorm' } as never;
    const entries = [{ speaker: 'builder', content: 'Hello', timestamp: '2026-01-01T00:00:00Z', taxonomy_refs: [{ node_id: node.id }] }] as never;
    expect(chatToMarkdown(entries, chatTopicOptions(options))).toContain('Builder');
    const html = chatToPrintHtml(entries, chatPrintOptions(options));
    expect(html).toContain('Builder');
    expect(html).not.toContain('x.example');
  });

  it("takes the pack's camps as speakers, and no legacy AI speaker names", async () => {
    const { campOfEntry } = await import('../glossaryRegistryAdd.js');
    const turn = (speaker: string) => [{ type: 'statement', speaker }] as never;
    expect(campOfEntry({ first_turn: 0 } as never, turn('witness')).camp).toBe('witness');
    expect(campOfEntry({ first_turn: 0 } as never, turn('prometheus')).camp).toBeUndefined();
  });
});
