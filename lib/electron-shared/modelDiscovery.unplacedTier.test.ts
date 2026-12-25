// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2968: a model the vendor lists whose id carries no tier word (gemini-4-hydrogen) is not gone. Absence is judged on the
// vendor's raw ids; a registered one is kept (with a WARN when the vendor lists it for another use); an unregistered one is offered and
// added only on an accept (t/3374).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let fileContent = '';
vi.mock('fs', () => ({
  default: {
    readFileSync: () => fileContent,
    writeFileSync: (_path: string, data: string) => { fileContent = data; },
  },
}));

import { refreshAIModels } from './modelDiscovery.js';
import { assessDrift } from './modelsDrift.js';
import { FlightRecorder } from '../flight-recorder/flightRecorder.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

const gm = (id: string) => ({ id, apiModelId: id, label: `label of ${id}`, backend: 'gemini' });
const baseConfig = () => ({
  backends: [{ id: 'gemini', label: 'Gemini' }],
  models: [gm('gemini-3.1-pro'), gm('gemini-3.5-flash-lite'), gm('gemini-4-hydrogen'), gm('gemini-4-neon')],
  defaults: { gemini: 'gemini-3.1-pro' },
  debateTiers: { advanced: { gemini: 'gemini-4-hydrogen' } },
  fallbackChains: { 'gemini-3.1-pro': ['gemini-3.5-flash-lite'] },
  lastRefreshed: null,
});

let catalog: string[] = [];
let methods = ['generateContent'];
const deps = { loadApiKey: (b: string) => (b === 'gemini' ? 'test-key' : null), repoRoot: '/fake', codeReferencedIds: ['gemini-4-hydrogen'] };
const savedIds = () => (JSON.parse(fileContent).models as { id: string }[]).map((m) => m.id).sort();

let recorder: FlightRecorder;
beforeEach(() => {
  fileContent = JSON.stringify(baseConfig());
  catalog = ['gemini-3.1-pro', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) throw new Error(`no network in test: ${url}`);
    return new Response(JSON.stringify({ models: catalog.map((id) => ({ name: `models/${id}`, displayName: `label of ${id}`, supportedGenerationMethods: methods })) }), { status: 200 });
  }));
  methods = ['generateContent'];
  recorder = new FlightRecorder({ capacity: 256 });
  setGlobalRecorder(recorder);
});
afterEach(() => { vi.unstubAllGlobals(); clearGlobalRecorder(); });

describe('a listed model with no tier word (t/2968)', () => {
  it('is not drift: the refresh writes, keeps every such registered entry unchanged and proposes nothing', async () => {
    catalog = catalog.filter((id) => id !== 'gemini-4-carbon');
    const dry = await refreshAIModels(deps, { dryRun: true });
    const r = dry.proposal!.addedIds.length + dry.proposal!.labelChanges.length === 0
      ? await refreshAIModels(deps)
      : await refreshAIModels(deps, { accept: { principal: 'host:test', proposal: dry.proposal!, approvedBy: 'CL', reason: 'r' } });
    expect(r.refusal).toBeUndefined();
    expect(r.written).toBe(true);
    expect(r.proposal?.changes).toEqual([]);
    expect(r.removedModels).toEqual([]);
    expect(savedIds()).toEqual(['gemini-3.1-pro', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon']);
    expect(JSON.parse(fileContent).models.find((m: { id: string }) => m.id === 'gemini-4-hydrogen')).toEqual(gm('gemini-4-hydrogen'));
    expect(assessDrift(r).drift).toEqual([]);
  });

  it('logs one WARN naming the registered ids it kept when the vendor lists them for another use', async () => {
    methods = ['countTokens'];
    await refreshAIModels(deps);
    const warns = recorder.buffer.drain().filter((e) => e.level === 'warn' && String(e.message).includes('cannot place'));
    expect(warns).toHaveLength(1);
    expect(String(warns[0].message)).toContain('gemini-4-hydrogen, gemini-4-neon');
  });

  it('offers an unregistered one as a new model, and adds it only on an accept (t/3374)', async () => {
    const r = await refreshAIModels(deps);
    expect(r.unplacedModels).toEqual(['gemini-4-carbon']);
    expect(r.refusal?.reason).toBe('proposal-required');
    expect(r.proposal?.addedIds).toEqual(['gemini-4-carbon']);
    expect(r.proposal?.changes).toEqual([]);
    expect(assessDrift(r).info).toContain('listed, tier unknown (never a default or tier by itself): gemini-4-carbon');
    expect(assessDrift(r).drift).toContain('listed model(s) not in ai-models.json: gemini-4-carbon');
    expect(savedIds()).not.toContain('gemini-4-carbon');
  });

  it('still refuses when a code-referenced model is absent from the raw list', async () => {
    catalog = catalog.filter((id) => id !== 'gemini-4-hydrogen');
    const r = await refreshAIModels(deps);
    expect(r.refusal).toEqual({ reason: 'code-referenced-absent', absent: [{ id: 'gemini-4-hydrogen', backend: 'gemini' }] });
    expect(r.written).toBe(false);
  });
});
