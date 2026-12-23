// t/2915: a debate run's threshold tuning never writes the tracked calibration-config.json.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localAdaptationPath, localAdaptationHistory, LOCAL_ADAPTATION_FILE } from './calibrationAdaptationFile.js';
import { applyRelevanceThresholdAdaptation } from './calibrationOptimizer.js';

let dir: string;
let tracked: string;
const config = () => JSON.stringify({ relevance: { embedding_threshold: 0.48, adaptation_enabled: true, adaptation_history: [] } }, null, 2) + '\n';
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-')); tracked = path.join(dir, 'calibration-config.json'); fs.writeFileSync(tracked, config()); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('localAdaptationPath', () => {
  it('seeds an untracked copy next to the tracked file and leaves the tracked bytes alone', () => {
    const before = fs.readFileSync(tracked, 'utf-8');
    const local = localAdaptationPath(tracked);
    expect(path.basename(local)).toBe(LOCAL_ADAPTATION_FILE);
    expect(fs.readFileSync(local, 'utf-8')).toBe(before);
    expect(fs.readFileSync(tracked, 'utf-8')).toBe(before);
  });
  it('keeps an existing local file (tuning accumulates there)', () => {
    const local = localAdaptationPath(tracked);
    fs.writeFileSync(local, JSON.stringify({ relevance: { embedding_threshold: 0.5, adaptation_history: [{ at: 't1' }] } }));
    expect(localAdaptationPath(tracked)).toBe(local);
    expect(localAdaptationHistory(local)).toEqual([{ at: 't1' }]);
  });
});

describe('the off switch comes from the tracked file', () => {
  it('an off switch set after the local copy was seeded stops the run, and turning it back on is picked up', () => {
    const local = localAdaptationPath(tracked);
    const set = (enabled: boolean) => fs.writeFileSync(tracked, config().replace('"adaptation_enabled": true', `"adaptation_enabled": ${enabled}`));
    const rec = { parameter: 'relevance_threshold', current_value: 0.48, recommended_value: 0.5, confidence: 'high', data_points_used: 20, rationale: 'test' } as never;
    const state = { debates_since_last_adjustment: 20, last_adjusted_at: null };
    set(false);
    expect(applyRelevanceThresholdAdaptation(rec, state, localAdaptationPath(tracked)).applied).toBe(false);
    expect(JSON.parse(fs.readFileSync(local, 'utf-8')).relevance.embedding_threshold).toBe(0.48);
    set(true);
    expect(applyRelevanceThresholdAdaptation(rec, state, localAdaptationPath(tracked)).applied).toBe(true);
  });
});

describe('a run applies its tuning through the local file', () => {
  it('writes the adaptation to the local copy and leaves the tracked config byte for byte', () => {
    const before = fs.readFileSync(tracked, 'utf-8');
    const rec = { parameter: 'relevance_threshold', current_value: 0.48, recommended_value: 0.5, confidence: 'high', data_points_used: 20, rationale: 'test' } as never;
    const local = localAdaptationPath(tracked);
    const r = applyRelevanceThresholdAdaptation(rec, { debates_since_last_adjustment: 20, last_adjusted_at: null }, local);
    expect(r.applied).toBe(true);
    expect(JSON.parse(fs.readFileSync(local, 'utf-8')).relevance.embedding_threshold).toBe(0.5);
    expect(fs.readFileSync(tracked, 'utf-8')).toBe(before);
  });
});

describe('the run path passes the local file (source pin)', () => {
  it('gapAndDrift.ts hands applyRelevanceThresholdAdaptation the local path, not the tracked default', () => {
    const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'claimExtractionPipeline/gapAndDrift.ts'), 'utf8');
    expect(src).toMatch(/applyRelevanceThresholdAdaptation\(\s*recommendation,\s*\{[^}]*\},\s*localPath,\s*\)/);
  });
});
