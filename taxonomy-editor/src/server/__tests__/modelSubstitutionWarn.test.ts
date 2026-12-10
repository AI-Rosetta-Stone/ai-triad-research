// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1769: a request served by a model other than the one it named logs ONE WARN with the requested id, the served id and the reason.
// The free tier's pin (policy) is logged where the model is resolved; the served-vs-requested check covers the provider chain.
// Which model is served is NOT changed by any of this.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';

const h = vi.hoisted(() => ({ warn: vi.fn(), tier: null as unknown }));
vi.mock('../logger.js', () => ({ log: { api: { warn: h.warn, info: vi.fn(), error: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn() }, security: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } } }));
const FREE = { level: 'free', allowedBackends: ['gemini'], pinnedModel: 'gemini-3.5-flash-lite', limits: { requestsPerMinute: 10, tokensPerDay: 1000 }, serverProvidedKey: true };
const PLATFORM = { level: 'platform', allowedBackends: ['gemini'], pinnedModel: undefined, limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false };
vi.mock('../ai/proxyTiers.js', () => ({ resolveTier: () => h.tier, isBackendAllowed: () => true }));
vi.mock('../ai/aiBackends.js', () => ({ resolveBackend: () => 'gemini' }));
vi.mock('../security/accessControl.js', () => ({ callerTierIdentity: () => ({ principalName: '', idp: '' }) }));
vi.mock('../security/userContext.js', () => ({ getCurrentUser: () => null }));
vi.mock('../featureFlags.js', () => ({ isAnonDebatesEnabled: () => true }));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.5-flash' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { warnModelSubstitution, resetModelSubstitutionForTest, MODEL_ID_LOG_MAX, PIN_WARN_INTERVAL_MS } from '../ai/modelSubstitution.js';
import { resolveGenerationContext } from '../routes/generationContext.js';

const req = (): http.IncomingMessage => ({ headers: {}, socket: { remoteAddress: '127.0.0.1' } }) as unknown as http.IncomingMessage;
const subst = () => h.warn.mock.calls.filter((c) => (c[0] as { event?: string }).event === 'model-substituted');

beforeEach(() => { h.warn.mockReset(); h.tier = FREE; resetModelSubstitutionForTest(); });

describe('warnModelSubstitution', () => {
  it('logs one WARN with the requested id, the served id, the reason and the tier', () => {
    expect(warnModelSubstitution('gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'free-tier-pinned-model', 'free')).toBe(true);
    expect(subst()).toHaveLength(1);
    const [fields, message] = subst()[0] as [Record<string, unknown>, string];
    expect(fields).toMatchObject({ component: 'ai-generate', requested_model: 'gemini-4-hydrogen', served_model: 'gemini-3.5-flash-lite', reason: 'free-tier-pinned-model', tier_level: 'free' });
    expect(message).toContain('gemini-4-hydrogen');
    expect(message).toContain('gemini-3.5-flash-lite');
    expect(message).toContain('free-tier-pinned-model');
  });
  it('is silent when the served model is the requested one, or either is missing', () => {
    expect(warnModelSubstitution('m', 'm', 'served-model-differs', 'byok')).toBe(false);
    expect(warnModelSubstitution(undefined, 'm', 'served-model-differs', 'byok')).toBe(false);
    expect(warnModelSubstitution('m', undefined, 'served-model-differs', 'byok')).toBe(false);
    expect(subst()).toHaveLength(0);
  });
});

describe('resolveGenerationContext: the free tier pin (t/1769)', () => {
  it('a guest asking for gemini-4-hydrogen is served the pinned model, UNCHANGED, and the substitution is logged once with the policy', () => {
    const { effectiveModel } = resolveGenerationContext(req(), 'gemini-4-hydrogen');
    expect(effectiveModel).toBe('gemini-3.5-flash-lite'); // routing is unchanged
    expect(subst()).toHaveLength(1);
    expect(subst()[0][0]).toMatchObject({ requested_model: 'gemini-4-hydrogen', served_model: 'gemini-3.5-flash-lite', reason: 'free-tier-pinned-model', tier_level: 'free' });
  });
  it('a free caller asking for the pinned model itself, or naming no model, logs nothing', () => {
    resolveGenerationContext(req(), 'gemini-3.5-flash-lite');
    resolveGenerationContext(req(), undefined);
    expect(subst()).toHaveLength(0);
  });
  it('a non-free tier honours the requested model and logs nothing', () => {
    h.tier = PLATFORM;
    expect(resolveGenerationContext(req(), 'gemini-4-hydrogen').effectiveModel).toBe('gemini-4-hydrogen');
    expect(subst()).toHaveLength(0);
  });
});

describe('hostile and repeated requests (Second Opinion p/252#225)', () => {
  it('a 10 000-character requested model is logged capped, never in full', () => {
    const huge = 'x'.repeat(10_000);
    expect(warnModelSubstitution(huge, 'gemini-3.5-flash-lite', 'served-model-differs', 'free')).toBe(true);
    const [fields, message] = subst()[0] as [Record<string, string>, string];
    expect(fields.requested_model).toHaveLength(MODEL_ID_LOG_MAX);
    expect(message.length).toBeLessThan(400);
  });
  it('only a non-empty string is logged: an object, number, array or empty string as the requested model is ignored', () => {
    for (const bad of [{ a: 1 }, 7, ['m'], '', null]) expect(warnModelSubstitution(bad, 'gemini-3.5-flash-lite', 'served-model-differs', 'free')).toBe(false);
    expect(subst()).toHaveLength(0);
  });
  it('the free-tier pin WARNs once per requested/served pair per hour, then again after the interval; another pair logs at once', () => {
    expect(warnModelSubstitution('m-a', 'pin', 'free-tier-pinned-model', 'free', 1000)).toBe(true);
    expect(warnModelSubstitution('m-a', 'pin', 'free-tier-pinned-model', 'free', 1000 + PIN_WARN_INTERVAL_MS - 1)).toBe(false);
    expect(warnModelSubstitution('m-b', 'pin', 'free-tier-pinned-model', 'free', 2000)).toBe(true);
    expect(warnModelSubstitution('m-a', 'pin', 'free-tier-pinned-model', 'free', 1000 + PIN_WARN_INTERVAL_MS)).toBe(true);
    expect(subst()).toHaveLength(3);
  });
  it('a served-model difference is never rate-limited', () => {
    for (let i = 0; i < 3; i++) expect(warnModelSubstitution('m', 'other', 'served-model-differs', 'byok', 1000)).toBe(true);
    expect(subst()).toHaveLength(3);
  });
  it('the pin table is bounded: a flood of distinct hostile model names does not grow it without limit and the newest pairs still log', () => {
    for (let i = 0; i < 500; i++) warnModelSubstitution(`junk-${i}`, 'pin', 'free-tier-pinned-model', 'free', 1000);
    expect(warnModelSubstitution('junk-499', 'pin', 'free-tier-pinned-model', 'free', 1001)).toBe(false); // still remembered
    expect(warnModelSubstitution('junk-0', 'pin', 'free-tier-pinned-model', 'free', 1001)).toBe(true); // evicted long ago
  });
});
