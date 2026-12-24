// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3117: with a second topic's pack, the desktop question, community and export handlers use that pack's camps.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const TMP = path.join(os.tmpdir(), `inquiry-pack-test-${process.pid}`);

const fetchMock = vi.hoisted(() => vi.fn());
const mockShowSaveDialog = vi.hoisted(() => vi.fn());
const mockPrintToPDF = vi.hoisted(() => vi.fn(async () => new Uint8Array([1, 2, 3])));
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: vi.fn(() => TMP) },
  net: { fetch: (...args: unknown[]) => fetchMock(...args) },
  dialog: { showSaveDialog: mockShowSaveDialog },
  BrowserWindow: Object.assign(
    vi.fn(function BrowserWindow() {
      return { loadURL: vi.fn(async () => {}), webContents: { printToPDF: mockPrintToPDF }, destroy: vi.fn() };
    }),
    { fromWebContents: vi.fn(() => ({})) },
  ),
}));

vi.mock('../fileIO.js', () => ({
  PROJECT_ROOT: '/fake/root',
  readTaxonomyFileFor: vi.fn(() => ({ nodes: [] })),
}));
vi.mock('../embeddings.js', () => ({ computeEmbeddings: vi.fn(async () => []) }));
vi.mock('../electronAIAdapter.js', () => ({
  // t/3614: registry replaced getModelMinTimeout as the required AIAdapter member.
  makeElectronAIAdapter: vi.fn(() => ({ generateText: vi.fn(), registry: { backends: [], models: [] } })),
}));
vi.mock('../../../../lib/debate/relevanceSelection.js', () => ({
  assembleNodeEmbeddings: vi.fn(async () => ({ nodeEmbeddings: {}, allNodeIds: [] })),
}));
vi.mock('../../../../lib/debate/headlessRunner.js', () => ({ runHeadlessDebate: vi.fn() }));
vi.mock('../../../../lib/debate/taxonomyLoader.js', () => ({ loadTaxonomyIn: vi.fn(() => ({})) }));   // t/2764: the handlers load with loadTaxonomyIn
vi.mock('../../../../lib/ai-client/registry.js', () => ({ loadModelRegistry: vi.fn(() => ({})) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn(() => null) }));

const runInquiryPipeline = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/debate/inquiryPipeline.js', () => ({ runInquiryPipeline }));

const saveDebateSession = vi.hoisted(() => vi.fn(async () => undefined));
const deleteDebateSession = vi.hoisted(() => vi.fn());
vi.mock('../debateIO.js', () => ({ saveDebateSession, deleteDebateSession }));

vi.mock('../communityReviewIO.js', () => ({
  isAzureReviewConfigured: vi.fn(() => false), adminReviewQueue: vi.fn(), adminReviewStats: vi.fn(),
  adminReviewDetail: vi.fn(), adminReviewAction: vi.fn(), adminRemoveCommunityItem: vi.fn(),
}));

import { ipcMain } from 'electron';
import { loadTopicAt } from '../openTopic.js';
import { registerInquiryHandlers } from '../ipc/inquiryHandlers.js';
import { registerCommunityHandlers } from '../ipc/communityHandlers.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import type { InquiryResult } from '../../../../lib/inquiry/index.js';

type Handler = (...args: unknown[]) => unknown;
const PACK_A = path.join(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a');
let h: Record<string, Handler>;

function answer(camp: string): InquiryResult {
  return {
    schemaVersion: 1,
    request: { question: 'Should the tide be fenced?', fidelity: 'quick' },
    campVerdicts: [{ camp, verdict: 'Yes.', nodes: [] }],
    convergences: [], evidenceLayers: [], unresolvedGaps: [], calibration: [],
    derivation: { fidelity: 'quick', models: {}, rounds: 1, callBudget: 1 },
    grounding: { nodesByCamp: {} },
    singleRunCaveat: 'One run.',
  } as unknown as InquiryResult;
}

describe("Ask a Question handlers on a second topic's camps (t/3117)", () => {
  beforeEach(async () => {
    (ipcMain.handle as unknown as { mockReset: () => void }).mockReset();
    fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ draftId: 'd1', link: '/community/draft/d1' }) });
    const loaded = await loadTopicAt(PACK_A);
    if (!('topic' in loaded)) throw new Error('fixture pack did not load');
    registerInquiryHandlers(loaded.topic);
    registerCommunityHandlers(loaded.topic);
    h = Object.fromEntries((ipcMain.handle as unknown as { mock: { calls: [string, Handler][] } }).mock.calls);
  });

  it('accepts a submission naming its own camps and refuses an AI camp', async () => {
    await h['submit-ask-to-community'](null, 'https://community.example.com', answer('bld'), '');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(h['submit-ask-to-community'](null, 'https://community.example.com', answer('acc'), '')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accepts a question and refuses one tagged with an AI camp key", () => {
    runInquiryPipeline.mockImplementation(() => new Promise(() => {}));
    expect(h['start-inquiry'](null, { question: 'Q?', fidelity: 'quick' })).toHaveProperty('jobId');
    const ai = { question: 'Q?', fidelity: 'quick', tagSelection: { pov: 'accelerationist', tag: 'x', mode: 'scope' } };
    expect(() => h['start-inquiry'](null, ai)).toThrow(/Invalid inquiry request/);
  });

  it("exports an answer under the pack's camp labels", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inquiry-pack-export-'));
    const filePath = path.join(root, 'out.md');
    mockShowSaveDialog.mockResolvedValue({ canceled: false, filePath });
    await h['export-inquiry-to-file']({ sender: {} }, answer('bld'), 't', 'markdown');
    expect(fs.readFileSync(filePath, 'utf-8')).toContain('Builder');
    guardedFs(root).rmSync(root, { recursive: true, force: true });
  });
});
