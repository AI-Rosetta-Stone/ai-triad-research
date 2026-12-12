// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Characterisation of lib/electron-shared/povMeta.ts (t/1968, phase 2 slice 1, gate t/1944#7 section 1). It pins what the module
// PRODUCES from the camp list, not the literals in its source: the values every consumer (42 files) sees today. It passes on the
// original code and must pass unchanged after the module reads the topic context.

import { describe, expect, it } from 'vitest';
import { getPovMeta, POV_KEYS, POV_META, povKeyFromNodeId } from './povMeta.js';

describe('POV_META (the default, AI topic)', () => {
  it('has the three camps in order and then situations, each with its label, short label, colour, css variable and id prefix', () => {
    expect(Object.keys(POV_META)).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations']);
    expect(POV_META).toEqual({
      accelerationist: { label: 'Accelerationist', shortLabel: 'Acc', color: '#16a34a', cssVar: '--color-acc', prefix: 'acc-' },
      safetyist: { label: 'Safetyist', shortLabel: 'Saf', color: '#dc2626', cssVar: '--color-saf', prefix: 'saf-' },
      skeptic: { label: 'Skeptic', shortLabel: 'Skp', color: '#ca8a04', cssVar: '--color-skp', prefix: 'skp-' },
      situations: { label: 'Situations', shortLabel: 'Sit', color: '#7c3aed', cssVar: '--color-sit', prefix: 'sit-' },
    });
  });
  it('POV_KEYS are the three camps in order, without situations', () => {
    expect([...POV_KEYS]).toEqual(['accelerationist', 'safetyist', 'skeptic']);
  });
});

describe('getPovMeta', () => {
  it('returns the entry of each key, the same object POV_META holds', () => {
    for (const key of [...POV_KEYS, 'situations'] as const) expect(getPovMeta(key)).toBe(POV_META[key]);
  });
});

describe('povKeyFromNodeId', () => {
  it('maps each camp prefix to its key, sit- to situations', () => {
    expect(povKeyFromNodeId('acc-beliefs-001')).toBe('accelerationist');
    expect(povKeyFromNodeId('saf-desires-012')).toBe('safetyist');
    expect(povKeyFromNodeId('skp-intentions-003')).toBe('skeptic');
    expect(povKeyFromNodeId('sit-001')).toBe('situations');
  });
  it('answers undefined for ids no camp owns: the retired cc- prefix, policy actions, an unprefixed or empty id, a prefix without its dash', () => {
    for (const id of ['cc-001', 'pol-001', 'xyz', '', 'acc', 'saf', 'skp', 'sit', 'ACC-beliefs-001', ' acc-001']) expect(povKeyFromNodeId(id), id).toBeUndefined();
  });
  it('is a prefix test: the rest of the id is not looked at', () => {
    expect(povKeyFromNodeId('acc-')).toBe('accelerationist');
    expect(povKeyFromNodeId('sit-anything at all')).toBe('situations');
  });
});
