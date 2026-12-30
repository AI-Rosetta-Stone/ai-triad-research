// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/4432 (t/4424 audit): `buildGroundingTaxonomy()` reads raw POV files and feeds
 * `InquiryPipelineDeps.taxonomy`, consumed by `runInquiryPipeline` for inquiry grounding and
 * relevance — a new-selection surface, so a superseded node must be excluded (SO C1, t/4355).
 * Mirrors inquiryHandlers.test.ts's scaffold: `runInquiryPipeline` is mocked so its call args
 * (specifically `deps.taxonomy.povNodes`) can be captured; the real `selectablePovNodes` filter
 * (lib/debate/supersession.js) is NOT mocked, since that's exactly what's under test.
 */

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../../../../lib/topic/index.js';
import { readTaxonomyFileFor } from '../fileIO.js';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const TMP = path.join(os.tmpdir(), `inquiry-superseded-grounding-${process.pid}`);

const h = vi.hoisted(() => ({
  povFileNodes: [] as unknown[],
}));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: vi.fn(() => TMP) },
  dialog: { showSaveDialog: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(), { fromWebContents: vi.fn(() => ({})) }),
}));

vi.mock('../fileIO.js', () => ({
  PROJECT_ROOT: '/fake/root',
  readTaxonomyFileFor: vi.fn((_ctx: unknown, pov: string) => (pov === 'situations' ? { nodes: [] } : { nodes: h.povFileNodes })),
}));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(), computeEmbeddings: vi.fn(async () => []) }));
vi.mock('../electronAIAdapter.js', () => ({
  makeElectronAIAdapter: vi.fn(() => ({ generateText: vi.fn(), registry: { backends: [], models: [] } })),
}));
// assembleNodeEmbeddings is real: no mock for lib/debate/relevanceSelection.js — buildGroundingTaxonomy
// calls it directly with the already-filtered nodes, so the production code path is exercised whole.
vi.mock('../../../../lib/debate/headlessRunner.js', () => ({ runHeadlessDebate: vi.fn() }));
vi.mock('../../../../lib/debate/taxonomyLoader.js', () => ({ loadTaxonomyIn: vi.fn(() => ({})) }));   // t/2764: the handlers load with loadTaxonomyIn
vi.mock('../../../../lib/ai-client/registry.js', () => ({ loadModelRegistry: vi.fn(() => ({})) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn(() => null) }));
// t/4682: inquiryHandlers now imports debateIO.js (to save the session for My Debates), whose
// top-level resolveDataPath() call this file's bare fileIO.js mock doesn't provide — stub the
// whole module out, this file isn't exercising that save path.
vi.mock('../debateIO.js', () => ({ saveDebateSession: vi.fn(async () => undefined) }));

const runInquiryPipeline = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/debate/inquiryPipeline.js', () => ({ runInquiryPipeline }));

import { ipcMain } from 'electron';
import { registerInquiryHandlers } from '../ipc/inquiryHandlers.js';

type Handler = (...args: unknown[]) => unknown;
function handlers(): Record<string, Handler> {
  const map: Record<string, Handler> = {};
  for (const [ch, fn] of (ipcMain.handle as unknown as { mock: { calls: [string, Handler][] } }).mock.calls) map[ch] = fn;
  return map;
}

const VALID_REQUEST = { question: 'Should AI be paused?', fidelity: 'quick' as const };
const LIVE = { id: 'acc-desires-100', label: 'Live node', description: 'd' };
const SUPERSEDED = { id: 'acc-desires-099', label: 'Old node', description: 'd', superseded_by: 'acc-desires-100' };

beforeEach(() => {
  (ipcMain.handle as unknown as { mockReset: () => void }).mockReset();
  runInquiryPipeline.mockReset();
  h.povFileNodes = [SUPERSEDED, LIVE];
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  registerInquiryHandlers(BUILTIN_AI_CONTEXT);
});
afterEach(() => { fs.rmSync(TMP, { recursive: true, force: true }); });

describe('buildGroundingTaxonomy: excludes superseded nodes from inquiry grounding (t/4432)', () => {
  it("the pipeline's taxonomy.povNodes omits the superseded node and keeps the live one", async () => {
    let capturedDeps: { taxonomy?: { povNodes?: { id: string }[] } } | undefined;
    runInquiryPipeline.mockImplementation((_req: unknown, deps: typeof capturedDeps) => {
      capturedDeps = deps;
      return Promise.resolve({
        schemaVersion: 1, request: VALID_REQUEST, campVerdicts: [], convergences: [],
        evidenceLayers: [], unresolvedGaps: [], calibration: [],
        derivation: { fidelity: 'quick', models: {}, rounds: 4, callBudget: 20 },
        grounding: { nodesByCamp: {} }, singleRunCaveat: 'x',
      });
    });
    const h2 = handlers();
    await h2['start-inquiry'](null, VALID_REQUEST);
    // Give buildGroundingTaxonomy's async work (inside start-inquiry) a tick to run.
    await new Promise((r) => setTimeout(r, 20));

    const ids = capturedDeps?.taxonomy?.povNodes?.map(n => n.id) ?? [];
    expect(ids).toContain('acc-desires-100');
    expect(ids).not.toContain('acc-desires-099');
  });
});

describe('buildGroundingTaxonomy reads the camps of the context it was registered with (t/1971 slice 2)', () => {
  it("reads each of the context's camp keys, in its order, then situations, all with that context", async () => {
    const reordered = createTopicContext({
      ...BUILTIN_AI_MANIFEST, camps: [BUILTIN_AI_MANIFEST.camps[2], { ...BUILTIN_AI_MANIFEST.camps[0], key: 'accel-renamed' }, BUILTIN_AI_MANIFEST.camps[1]],
    } as unknown as TopicManifest, { packRoot: '<test>' });
    (ipcMain.handle as unknown as { mockReset: () => void }).mockReset();
    registerInquiryHandlers(reordered);
    runInquiryPipeline.mockResolvedValue({
      schemaVersion: 1, request: VALID_REQUEST, campVerdicts: [], convergences: [], evidenceLayers: [], unresolvedGaps: [], calibration: [],
      derivation: { fidelity: 'quick', models: {}, rounds: 4, callBudget: 20 }, grounding: { nodesByCamp: {} }, singleRunCaveat: 'x',
    });
    vi.mocked(readTaxonomyFileFor).mockClear();
    await handlers()['start-inquiry'](null, VALID_REQUEST);
    await new Promise((r) => setTimeout(r, 20));
    expect(vi.mocked(readTaxonomyFileFor).mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [reordered, 'situations'], [reordered, 'skeptic'], [reordered, 'accel-renamed'], [reordered, 'safetyist'],
    ]);
  });
});
