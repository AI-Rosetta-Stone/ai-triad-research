// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';

// t/1260: the calibration record logs the threshold the selector reads (relevance.embedding_threshold),
// not the DEFAULT_RELEVANCE_THRESHOLD constant.
const records: Array<{ level?: string; message?: string }> = [];
vi.mock('../flight-recorder/index.js', async (orig) => {
  const mod = await orig<typeof import('../flight-recorder/index.js')>();
  return { ...mod, getGlobalRecorder: () => ({ record: (e: { level?: string; message?: string }) => { records.push(e); } }) };
});

import { liveRelevanceThreshold } from './liveRelevanceThreshold.js';
import { DEFAULT_RELEVANCE_THRESHOLD } from './constants.js';
import { loadProvisionalWeights } from './phaseTransitions.js';

afterEach(() => { records.length = 0; });

describe('liveRelevanceThreshold', () => {
  it('returns the config value the selector reads, not the constant', () => {
    expect(liveRelevanceThreshold({ relevance: { embedding_threshold: 0.48 } })).toBe(0.48);
    expect(records).toHaveLength(0);
  });
  it('follows a changed config value (an optimizer write)', () => {
    expect(liveRelevanceThreshold({ relevance: { embedding_threshold: 0.51 } })).toBe(0.51);
  });
  it('matches the shipped calibration-config value', () => {
    const shipped = loadProvisionalWeights().relevance!.embedding_threshold;
    expect(liveRelevanceThreshold(loadProvisionalWeights())).toBe(shipped);
  });
  it('falls back to the default with a WARN when the config has no value', () => {
    expect(liveRelevanceThreshold({})).toBe(DEFAULT_RELEVANCE_THRESHOLD);
    expect(liveRelevanceThreshold({ relevance: {} })).toBe(DEFAULT_RELEVANCE_THRESHOLD);
    expect(liveRelevanceThreshold({ relevance: { embedding_threshold: Number.NaN } })).toBe(DEFAULT_RELEVANCE_THRESHOLD);
    expect(records).toHaveLength(3);
    expect(records[0].level).toBe('warn');
    expect(records[0].message).toContain('t/1260');
  });
});

describe('the engine passes the live value to the calibration extract (t/1260, Quality)', () => {
  it('debateEngine.ts hands extractCalibrationData liveRelevanceThreshold(weights), not a constant', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('./debateEngine.ts', import.meta.url), 'utf-8');
    expect(src).toMatch(/relevanceThreshold:\s*liveRelevanceThreshold\(weights\)/);
    expect(src).not.toMatch(/relevanceThreshold:\s*(DEFAULT_RELEVANCE_THRESHOLD|0\.\d+)/);
  });
});
