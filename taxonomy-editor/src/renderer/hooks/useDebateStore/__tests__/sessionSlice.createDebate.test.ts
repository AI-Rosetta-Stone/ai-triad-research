// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590: characterization of createDebate, written against the ORIGINAL method before it was split into
// helpers (complexity 43 -> <=10). Pins what it does today, including the quirk that a refused quota
// check is caught by its own try/catch and does not stop the creation.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, mockTaxonomyState } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { setActiveDebateId } from '@bridge';
import { trackDebateStart } from '../../../lib/analyticsEmitter';

vi.mock('../../../lib/analyticsEmitter', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../lib/analyticsEmitter')>()), trackDebateStart: vi.fn() }));

const { mockRecord, mockSetEventContext } = vi.hoisted(() => ({ mockRecord: vi.fn(), mockSetEventContext: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord, setEventContext: mockSetEventContext }) }));

type Api = typeof mockApi & { getDebateQuotaStatus: ReturnType<typeof vi.fn> };
const api = mockApi as Api;
const POVERS = ['accelerationist', 'safetyist'] as const;
const create = (topic = 'Topic', ...rest: unknown[]) =>
  (useDebateStore.getState().createDebate as (...a: unknown[]) => Promise<string>)(topic, [...POVERS], false, ...rest);
const session = () => useDebateStore.getState().activeDebate!;
const warnMessages = () => mockRecord.mock.calls.map(c => c[0]).filter(r => r.level === 'warn').map(r => r.message as string).filter(m => !m.startsWith('model-fingerprint:'));

beforeEach(() => {
  mockRecord.mockClear();
  mockSetEventContext.mockClear();
  api.getDebateQuotaStatus = vi.fn().mockResolvedValue({ allowed: true, current: 1, limit: 10 });
  api.saveDebateSession.mockClear();
  api.trackEvent.mockClear();
  api.setDebateTemperature.mockClear().mockResolvedValue(undefined);
  vi.mocked(setActiveDebateId).mockClear();
});

describe('createDebate: quota pre-check', () => {
  it('an allowed quota records no warning', async () => {
    await create();
    expect(warnMessages()).toEqual([]);
  });

  it('a refused quota sets debateError, records the pre-check warning, and still creates the debate', async () => {
    api.getDebateQuotaStatus.mockResolvedValue({ allowed: false, current: 10, limit: 10 });
    const id = await create();
    expect(useDebateStore.getState().debateError).toBe("You've reached the debate limit (10/10). Delete existing debates to start a new one.");
    expect(warnMessages()).toContain('Quota pre-check failed — proceeding (save-time check is safety net)');
    expect(useDebateStore.getState().activeDebateId).toBe(id);
  });

  it('a failing quota call records the warning and proceeds without setting debateError', async () => {
    useDebateStore.setState({ debateError: null });
    api.getDebateQuotaStatus.mockRejectedValue(new Error('offline'));
    const id = await create();
    expect(warnMessages()).toEqual(['Quota pre-check failed — proceeding (save-time check is safety net)']);
    expect(useDebateStore.getState().debateError).toBeNull();
    expect(useDebateStore.getState().activeDebateId).toBe(id);
  });
});

describe('createDebate: title', () => {
  it('uses the trimmed options.title', async () => {
    await create('Topic', 'topic', '', '', undefined, undefined, undefined, undefined, { title: '  My title  ' });
    expect(session().title).toBe('My title');
  });

  it('falls back to the topic when options.title is blank', async () => {
    await create('Topic', 'topic', '', '', undefined, undefined, undefined, undefined, { title: '   ' });
    expect(session().title).toBe('Topic');
  });

  it('keeps a 60-character topic whole and cuts a 61-character one to 57 characters plus an ellipsis', async () => {
    const sixty = 'a'.repeat(60);
    await create(sixty);
    expect(session().title).toBe(sixty);
    await create('b'.repeat(61));
    expect(session().title).toBe(`${'b'.repeat(57)}...`);
  });
});

describe('createDebate: the session it builds', () => {
  it('records the plain arguments and the defaults', async () => {
    const id = await create('Why', undefined, undefined, undefined);
    const s = session();
    expect(s.id).toBe(id);
    expect(s.run_id).toEqual(expect.any(String));
    expect(s.run_id).not.toBe(id);
    expect(s.phase).toBe('setup');
    expect(s.topic).toEqual({ original: 'Why', refined: null, final: 'Why', background: undefined });
    expect(s.source_type).toBe('topic');
    expect(s.source_ref).toBe('');
    expect(s.source_content).toBe('');
    expect(s.active_povers).toEqual([...POVERS]);
    expect(s.user_is_pover).toBe(false);
    expect(s.transcript).toEqual([]);
    expect(s.context_summaries).toEqual([]);
    expect(s.generated_with_prompt_version).toBe('dolce-phase-1');
    expect(s.protocol_id).toBe('structured');
    expect(s.exclude_greatest_hits).toBe(false);
    expect(s.origin).toEqual({ mode: 'gui' });
    expect(s.created_at).toBe(s.updated_at);
    expect(s).not.toHaveProperty('narrative_voicing_enabled');
    expect(s.adaptive_staging).toBeUndefined();
    expect(s.debate_temperature).toBeUndefined();
    expect(s.evaluator_model).toBeUndefined();
    expect(s.speaker_models).toBeUndefined();
    expect(s.stage_models).toBeUndefined();
    expect(s.model_tier).toBeUndefined();
  });

  it('threads the source arguments, protocol and background', async () => {
    await create('Why', 'document', 'ref-1', 'the content', undefined, 'p1', undefined, undefined, { background: 'ctx' });
    const s = session();
    expect(s.source_type).toBe('document');
    expect(s.source_ref).toBe('ref-1');
    expect(s.source_content).toBe('the content');
    expect(s.protocol_id).toBe('p1');
    expect(s.topic.background).toBe('ctx');
  });

  it('an empty background and an empty evaluator model become undefined', async () => {
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { background: '', evaluatorModel: '' });
    expect(session().topic.background).toBeUndefined();
    expect(session().evaluator_model).toBeUndefined();
  });

  it('uses the debate model argument, else the taxonomy default', async () => {
    await create('Why', 'topic', '', '', 'my-model');
    expect(session().debate_model).toBe('my-model');
    expect(useDebateStore.getState().debateModel).toBe('my-model');
    await create('Why');
    expect(session().debate_model).toBe(mockTaxonomyState.geminiModel);
    expect(useDebateStore.getState().debateModel).toBe(mockTaxonomyState.geminiModel);
  });

  it('a new debate from a store at its initial audience saves the explicit default, general_public (t/2193)', async () => {
    useDebateStore.setState({ audience: useDebateStore.getInitialState().audience } as never);
    await create('Why');
    expect(session().audience).toBe('general_public');
  });

  it('uses the audience argument, else the store audience', async () => {
    useDebateStore.setState({ audience: 'policymakers' } as never);
    await create('Why');
    expect(session().audience).toBe('policymakers');
    await create('Why', 'topic', '', '', undefined, undefined, undefined, 'academic');
    expect(session().audience).toBe('academic');
  });

  it('threads evaluator, speaker models, model tier and a COPY of the stage models', async () => {
    const stageModels = { brief: 'b', plan: 'p', cite: 'c' };
    const speakerModels = { accelerationist: 'm1' };
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { evaluatorModel: 'ev', speakerModels, modelTier: 'advanced', stageModels });
    const s = session();
    expect(s.evaluator_model).toBe('ev');
    expect(s.speaker_models).toEqual(speakerModels);
    expect(s.model_tier).toBe('advanced');
    expect(s.stage_models).toEqual(stageModels);
    expect(s.stage_models).not.toBe(stageModels);
  });

  it('records excludeGreatestHits true and narrative voicing only when asked', async () => {
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { excludeGreatestHits: true, narrativeVoicing: true });
    expect(session().exclude_greatest_hits).toBe(true);
    expect(session().narrative_voicing_enabled).toBe(true);
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { narrativeVoicing: false });
    expect(session()).not.toHaveProperty('narrative_voicing_enabled');
  });

  it('records the temperature', async () => {
    await create('Why', 'topic', '', '', undefined, undefined, 0.7);
    expect(session().debate_temperature).toBe(0.7);
    expect(useDebateStore.getState().debateTemperature).toBe(0.7);
  });

  it('adaptive staging: absent unless asked; pacing defaults to moderate; bounds and step mode are passed through', async () => {
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { pacing: 'tight' });
    expect(session().adaptive_staging).toBeUndefined();
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { useAdaptiveStaging: true });
    expect(session().adaptive_staging).toEqual({ enabled: true, pacing: 'moderate', phase_bounds_override: undefined, step_mode: undefined });
    const phaseBoundsOverride = { maxConfrontationRounds: 2 };
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { useAdaptiveStaging: true, pacing: 'thorough', phaseBoundsOverride, stepMode: true });
    expect(session().adaptive_staging).toEqual({ enabled: true, pacing: 'thorough', phase_bounds_override: phaseBoundsOverride, step_mode: true });
    await create('Why', 'topic', '', '', undefined, undefined, undefined, undefined, { useAdaptiveStaging: true, stepMode: false });
    expect(session().adaptive_staging?.step_mode).toBeUndefined();
  });
});

describe('createDebate: saving, state and recorder', () => {
  it('saves the session, tracks the start, sets the store and the active id, and returns the id', async () => {
    useDebateStore.setState({ communityReadOnly: true } as never);
    const id = await create('A topic', 'topic', '', '', undefined, 'p9');
    const s = session();
    expect(api.saveDebateSession).toHaveBeenCalledWith(s, 'createDebate');
    expect(api.trackEvent).toHaveBeenCalledWith('debate_start', 'debate', { topic: 'A topic', protocol: 'p9' });
    expect(setActiveDebateId).toHaveBeenCalledWith(id);
    const st = useDebateStore.getState();
    expect(st.activeDebateId).toBe(id);
    expect(st.communityReadOnly).toBe(false);
    expect(st.debateTemperature).toBeNull();
    expect(api.setDebateTemperature).toHaveBeenCalledWith(null);
  });

  it('tracks the default protocol name when none is given', async () => {
    await create('A topic');
    expect(api.trackEvent).toHaveBeenCalledWith('debate_start', 'debate', { topic: 'A topic', protocol: 'structured' });
  });

  it('openingOrder holds exactly the AI seats that are in the debate', async () => {
    await (useDebateStore.getState().createDebate as (...a: unknown[]) => Promise<string>)('T', ['accelerationist', 'skeptic', 'human'], true);
    const order = useDebateStore.getState().openingOrder;
    expect([...order].sort()).toEqual(['accelerationist', 'skeptic']);
  });

  it('a temperature the backend refuses is recorded as a non-critical warning, not thrown', async () => {
    api.setDebateTemperature.mockRejectedValue(new Error('nope'));
    await create('T', 'topic', '', '', undefined, undefined, 0.5);
    await Promise.resolve();
    expect(api.setDebateTemperature).toHaveBeenCalledWith(0.5);
    expect(warnMessages()).toContain('setDebateTemperature failed (non-critical)');
  });

  it('reloads the session list', async () => {
    api.listDebateSessionsMeta.mockClear();
    await create('T');
    expect(api.listDebateSessionsMeta).toHaveBeenCalledTimes(1);
  });

  it('records the event context and the two creation events', async () => {
    const id = await create('A topic', 'topic', 'r1', '', 'm', 'p9');
    const runId = session().run_id;
    expect(mockSetEventContext).toHaveBeenCalledWith({ debate_id: id, run_id: runId });
    const records = mockRecord.mock.calls.map(c => c[0]);
    expect(records).toContainEqual({ type: 'lifecycle', component: 'debate-store', level: 'info', debate_id: id, run_id: runId, message: 'Debate created', data: { topic: 'A topic', povers: [...POVERS], protocol: 'p9', model: 'm' } });
    expect(records).toContainEqual({ type: 'debate.phase', component: 'debate-store', level: 'info', debate_id: id, run_id: runId, message: 'debate.start', data: { phase: 'setup', topic: 'A topic', povers: [...POVERS], protocol: 'p9', model: 'm', audience: session().audience, source_type: 'topic', source_ref: 'r1' } });
  });

  it('a failing save rejects and leaves no active debate', async () => {
    useDebateStore.setState({ activeDebateId: null, activeDebate: null });
    api.saveDebateSession.mockRejectedValueOnce(new Error('disk full'));
    await expect(create('T')).rejects.toThrow('disk full');
    expect(useDebateStore.getState().activeDebateId).toBeNull();
    expect(api.trackEvent).not.toHaveBeenCalled();
    expect(setActiveDebateId).not.toHaveBeenCalled();
  });
});

describe('createDebate: details pinned after the split (t/1590)', () => {
  it('records the whole quota pre-check failure record', async () => {
    api.getDebateQuotaStatus.mockRejectedValue(new TypeError('offline'));
    await create();
    const rec = mockRecord.mock.calls.map(c => c[0]).find(r => r.message?.startsWith('Quota pre-check failed'));
    expect(rec).toMatchObject({ type: 'system.error', component: 'debate-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: offline' } });
  });

  it('stamps app_version from the build define when there is one, and leaves it undefined otherwise', async () => {
    vi.stubGlobal('__APP_VERSION__', '9.9.9');
    await create();
    expect(session().app_version).toBe('9.9.9');
    vi.unstubAllGlobals();
    const saved = (globalThis as Record<string, unknown>).__APP_VERSION__;
    delete (globalThis as Record<string, unknown>).__APP_VERSION__;
    try {
      await create();
      expect(session().app_version).toBeUndefined();
    } finally {
      if (saved !== undefined) (globalThis as Record<string, unknown>).__APP_VERSION__ = saved;
    }
  });

  it('tells analytics the title and the protocol, defaulting to structured', async () => {
    vi.mocked(trackDebateStart).mockClear();
    const id = await create('A topic', 'topic', '', '', undefined, 'p9');
    expect(trackDebateStart).toHaveBeenCalledWith(id, 'A topic', 'p9');
    await create('A topic');
    expect(trackDebateStart).toHaveBeenLastCalledWith(session().id, 'A topic', 'structured');
  });

  it('shuffles the opening order with Fisher-Yates over the AI seats (random pinned to 0)', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      await (useDebateStore.getState().createDebate as (...a: unknown[]) => Promise<string>)('T', ['accelerationist', 'safetyist', 'skeptic'], false);
      expect(useDebateStore.getState().openingOrder).toEqual(['safetyist', 'skeptic', 'accelerationist']);
      random.mockReturnValue(0.99);
      await (useDebateStore.getState().createDebate as (...a: unknown[]) => Promise<string>)('T', ['accelerationist', 'safetyist', 'skeptic'], false);
      expect(useDebateStore.getState().openingOrder).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    } finally {
      random.mockRestore();
    }
  });

  it('a single AI seat keeps its place', async () => {
    await (useDebateStore.getState().createDebate as (...a: unknown[]) => Promise<string>)('T', ['skeptic'], true);
    expect(useDebateStore.getState().openingOrder).toEqual(['skeptic']);
  });
});

describe('createDebate: model fingerprint and seat tags (Quality p/57#787 pins)', () => {
  const SPEAKER_MODELS = { accelerationist: 'm-a', safetyist: 'm-s' };

  it('spreads the t/4044 fingerprint fields onto the session at creation', async () => {
    await create('Topic', 'topic', '', '', undefined, undefined, undefined, undefined, { speakerModels: SPEAKER_MODELS });
    expect(session()).toMatchObject({ initial_speaker_models: SPEAKER_MODELS, failover_tracking: 'unavailable' });
  });

  it('a single-model debate is stamped failover_tracking unavailable with no initial speaker models', async () => {
    await create();
    expect(session().failover_tracking).toBe('unavailable');
    expect(session().initial_speaker_models).toBeUndefined();
  });

  it('keeps options.seatTags on the session as seat_tags', async () => {
    const seatTags = { accelerationist: { pov_tag: 'acc', tag_mode: 'scope' } };
    await create('Topic', 'topic', '', '', undefined, undefined, undefined, undefined, { seatTags });
    expect(session().seat_tags).toEqual(seatTags);
  });

  it('leaves the seat_tags key absent when none are given or the map is empty', async () => {
    await create();
    expect('seat_tags' in session()).toBe(false);
    await create('Topic', 'topic', '', '', undefined, undefined, undefined, undefined, { seatTags: {} });
    expect('seat_tags' in session()).toBe(false);
  });
});
