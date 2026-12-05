// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { optimizeRelevanceThreshold, readConfiguredRelevanceThreshold } from './calibrationOptimizer.js';
import type { CalibrationDataPoint } from './calibrationLogger.js';

// t/1261: the relevance-threshold step starts from the threshold the selector reads, not from a
// logged row. Rows written before t/1260 carry the constant 0.45 and the log is read oldest first.
function rows(n: number, o: Partial<CalibrationDataPoint> = {}): CalibrationDataPoint[] {
  return Array.from({ length: n }, () => ({
    relevance_threshold: 0.45, avg_utilization_rate: 0.6, avg_primary_utilization: 0.7, ...o,
  }) as unknown as CalibrationDataPoint);
}
const LOW_PRIMARY = { avg_utilization_rate: 0.6, avg_primary_utilization: 0.3 }; // step down 0.02
const LOW_UTIL = { avg_utilization_rate: 0.2, avg_primary_utilization: 0.7 };    // step up 0.03

describe('optimizeRelevanceThreshold with the live threshold', () => {
  it('steps down from the live 0.48, not from an old row\'s 0.45', () => {
    const r = optimizeRelevanceThreshold(rows(10, LOW_PRIMARY), 0.48)!;
    expect(r.current_value).toBe(0.48);
    expect(r.recommended_value).toBe(0.46);
  });
  it('steps up from the live 0.48', () => {
    const r = optimizeRelevanceThreshold(rows(10, LOW_UTIL), 0.48)!;
    expect(r.recommended_value).toBe(0.51);
  });
  it('reports no change when healthy, at the live value', () => {
    const r = optimizeRelevanceThreshold(rows(10), 0.48)!;
    expect(r.current_value).toBe(0.48);
    expect(r.recommended_value).toBe(0.48);
  });
  it('gives NO recommendation when the live value is unavailable, however the old rows look', () => {
    expect(optimizeRelevanceThreshold(rows(10, LOW_PRIMARY))).toBeNull();
    expect(optimizeRelevanceThreshold(rows(10, LOW_PRIMARY), Number.NaN)).toBeNull();
    expect(optimizeRelevanceThreshold(rows(10, LOW_UTIL), undefined)).toBeNull();
  });
  it('steps from the live value even when the oldest row says 0.45 and newer rows say 0.48', () => {
    const mixed = [...rows(1, LOW_PRIMARY), ...rows(9, { ...LOW_PRIMARY, relevance_threshold: 0.48 })];
    const r = optimizeRelevanceThreshold(mixed, 0.48)!;
    expect(r.current_value).toBe(0.48);
    expect(r.recommended_value).toBe(0.46);
  });
  it('still returns null below 5 usable rows', () => {
    expect(optimizeRelevanceThreshold(rows(4), 0.48)).toBeNull();
  });
});

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function cfg(json: unknown): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-')); dirs.push(d);
  const p = path.join(d, 'calibration-config.json'); fs.writeFileSync(p, JSON.stringify(json)); return p;
}

describe('readConfiguredRelevanceThreshold', () => {
  it('reads the config value fresh from the given file', () => {
    const p = cfg({ relevance: { embedding_threshold: 0.51 } });
    expect(readConfiguredRelevanceThreshold(p)).toBe(0.51);
    fs.writeFileSync(p, JSON.stringify({ relevance: { embedding_threshold: 0.44 } }));
    expect(readConfiguredRelevanceThreshold(p)).toBe(0.44);
  });
  it('is undefined for a missing file, a missing block or a non-number', () => {
    expect(readConfiguredRelevanceThreshold(path.join(os.tmpdir(), 'no-such-t1261', 'x.json'))).toBeUndefined();
    expect(readConfiguredRelevanceThreshold(cfg({}))).toBeUndefined();
    expect(readConfiguredRelevanceThreshold(cfg({ relevance: { embedding_threshold: 'x' } }))).toBeUndefined();
  });
  it('matches the shipped config by default', () => {
    const shipped = JSON.parse(fs.readFileSync(new URL('./calibration-config.json', import.meta.url), 'utf-8'));
    expect(readConfiguredRelevanceThreshold()).toBe(shipped.relevance.embedding_threshold);
  });
});
