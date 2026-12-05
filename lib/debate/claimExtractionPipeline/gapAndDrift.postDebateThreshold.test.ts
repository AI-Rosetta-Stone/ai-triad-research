// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// t/1261: the post-debate path must write nothing when the live relevance threshold is unavailable,
// and must step from the live value (0.48 -> 0.46) when it is available, not from the oldest row (0.45).
const applyCalls: Array<{ recommendation: unknown; weightsPath?: string }> = [];
let live: number | undefined;
vi.mock('../calibrationOptimizer.js', async (orig) => {
  const mod = await orig<typeof import('../calibrationOptimizer.js')>();
  return {
    ...mod,
    readConfiguredRelevanceThreshold: () => live,
    applyRelevanceThresholdAdaptation: (recommendation: unknown, _state: unknown, weightsPath?: string) => {
      applyCalls.push({ recommendation, weightsPath });
      return { applied: false, reason: 'spy: nothing written' };
    },
  };
});

import { runPostDebateCalibration } from './gapAndDrift.js';
import type { ClaimExtractionContext } from './context.js';

const dirs: string[] = [];
afterEach(() => { applyCalls.length = 0; for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function dataRootWithRows(n: number): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'post-'));
  dirs.push(root);
  fs.mkdirSync(path.join(root, 'calibration', 'core'), { recursive: true });
  // The oldest row carries the old constant 0.45; primary utilization is low, so the step is down.
  const lines = Array.from({ length: n }, (_, i) => JSON.stringify({
    timestamp: `2026-01-0${i + 1}T00:00:00Z`, relevance_threshold: i === 0 ? 0.45 : 0.48,
    avg_utilization_rate: 0.6, avg_primary_utilization: 0.3,
  }));
  fs.writeFileSync(path.join(root, 'calibration', 'core', 'calibration-log.jsonl'), lines.join('\n') + '\n');
  return root;
}
const ctx = { session: { id: 'd1' }, warn: vi.fn() } as unknown as ClaimExtractionContext;

describe('runPostDebateCalibration live threshold (t/1261)', () => {
  it('hands the adaptation NO recommendation when the live value is missing, so nothing is written', () => {
    live = undefined;
    runPostDebateCalibration(ctx, dataRootWithRows(9));
    expect(applyCalls).toHaveLength(1);
    expect(applyCalls[0].recommendation).toBeNull();
  });
  it('steps down from the live 0.48 to 0.46, while the oldest row is 0.45', () => {
    live = 0.48;
    runPostDebateCalibration(ctx, dataRootWithRows(9));
    const rec = applyCalls[0].recommendation as { current_value: number; recommended_value: number };
    expect(rec.current_value).toBe(0.48);
    expect(rec.recommended_value).toBe(0.46);
  });
});
