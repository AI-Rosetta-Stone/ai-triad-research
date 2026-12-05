// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

// t/1288 (t/1260 repeat guard): four calibration-log fields are constant echoes, because
// extract.ts logs a fallback for config fields no caller sets. The optimizer reads its `current`
// from the first logged row, so the moment one of them becomes an applied optimizer parameter it
// would step from the echoed constant, not the live value (the t/1260 bug).
const ECHOED_PARAMS = [
  'crux_resolution.polarity_resolved', // logs polarity_resolved_threshold
  'semantic_recycling_threshold',
  'cluster_min_similarity',
  'duplicate_similarity_threshold',
];

function appliedCases(): string[] {
  const src = fs.readFileSync(new URL('./calibrationOptimizer.ts', import.meta.url), 'utf-8');
  const start = src.indexOf('switch (result.parameter)');
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf('\n        }\n', start);
  return [...src.slice(start, end).matchAll(/case '([^']+)':/g)].map(m => m[1]);
}

describe('echoed calibration parameters are never applied (t/1288)', () => {
  it('the apply switch has cases and none is an echoed parameter', () => {
    const cases = appliedCases();
    expect(cases.length).toBeGreaterThan(0);
    for (const p of ECHOED_PARAMS) {
      expect(cases, `${p} is applied by the optimizer while extract.ts still logs a constant for it. ` +
        'It would step from the echoed value (t/1260). Pass the live value into extractCalibrationData first, ' +
        'then remove it from ECHOED_PARAMS here.').not.toContain(p);
    }
  });
  it('the guard sees the real applied parameters', () => {
    expect(appliedCases()).toContain('relevance_threshold');
  });
  it('cluster_min_similarity is held with a reason, not written', () => {
    const src = fs.readFileSync(new URL('./calibrationOptimizer.ts', import.meta.url), 'utf-8');
    expect(src).toContain("cluster_min_similarity: 'no live parameter (t/1288)'");
  });
});
