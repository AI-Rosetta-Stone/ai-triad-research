// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823: work that keeps running after its action returns holds the draft's rule, even once another debate is open.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const pending = vi.hoisted(() => ({ details: vi.fn(), evaluate: vi.fn() }));
vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));
vi.mock('../../../utils/detailsQueue', async importOriginal => ({ ...await importOriginal<object>(), enqueueDetails: pending.details }));
vi.mock('../../useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({}), setState: vi.fn() } }));
vi.mock('../shared/modelConfig', () => ({ getConfiguredModel: () => 'claude-picked' }));
vi.mock('../shared/generation', () => ({ phaseGuardedSet: vi.fn() }));
vi.mock('@lib/debate/neutralEvaluator', () => ({ buildSpeakerMapping: () => ({}), runNeutralEvaluation: pending.evaluate }));

import { setDraftConfinement, isDraftConfined } from '../../../bridge/draftConfinement';
import { queueDetails } from '../slices/reflectionDetails';
import { runNeutralCheckpoint } from '../shared/neutralCheckpoint';

const draft = { use: 'test_draft' as const, debate_model: 'claude-picked' };
const debate = { ...draft, active_povers: ['skeptic'], topic: { final: 't', original: 't' }, transcript: [], context_summaries: [], neutral_evaluations: [] };
let open: typeof draft | null;
let finish: () => void;
const stillRunning = () => new Promise<void>(resolve => { finish = resolve; });

beforeEach(() => {
  open = draft;
  setDraftConfinement(() => open);
});

describe('background work on a draft (t/3823)', () => {
  it('keeps the rule while the details queue runs', async () => {
    pending.details.mockImplementation(stillRunning);
    queueDetails('skeptic', 'skp-beliefs-001', vi.fn() as never, (() => ({})) as never);
    open = null;
    expect(isDraftConfined()).toBe(true);
    finish();
    await vi.waitFor(() => expect(isDraftConfined()).toBe(false));
  });

  it('keeps the rule while a neutral checkpoint runs', async () => {
    pending.evaluate.mockImplementation(async () => { await stillRunning(); return { cruxes: [], claims: [], overall_assessment: { notes: '' } }; });
    const done = runNeutralCheckpoint('baseline', (() => ({ activeDebate: debate })) as never, vi.fn(), vi.fn());
    await vi.waitFor(() => expect(pending.evaluate).toHaveBeenCalled());
    open = null;
    expect(isDraftConfined()).toBe(true);
    finish();
    await done;
    expect(isDraftConfined()).toBe(false);
  });
});
