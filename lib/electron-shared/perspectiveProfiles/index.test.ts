// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import {
  PERSPECTIVE_ORDER,
  PERSPECTIVE_PROFILES,
  PERSPECTIVE_PROFILE_SUBTITLE,
  PERSPECTIVE_PROFILE_TERM,
  SKEPTIC_VARIANTS,
  getPerspectiveProfile,
  listPerspectiveProfiles,
  profileProblems,
  type PerspectiveProfile,
} from './index.js';

const entries = (): [string, PerspectiveProfile][] => {
  const p = PERSPECTIVE_PROFILES.profiles;
  return [
    ['accelerationist', p.accelerationist],
    ['safetyist', p.safetyist],
    ['skeptic', p.skeptic],
    ...SKEPTIC_VARIANTS.map((v): [string, PerspectiveProfile] => [`skeptic.${v}`, p.skeptic.variants[v]]),
  ];
};

const keysOf = (p: PerspectiveProfile): string[] => Object.keys(p).filter((k) => k !== 'variants').sort();

describe('perspective profiles (t/1397)', () => {
  it('has the three camps in the fixed order Accelerationist, Safetyist, Skeptic', () => {
    expect(PERSPECTIVE_ORDER).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(PERSPECTIVE_PROFILES.order).toEqual([...PERSPECTIVE_ORDER]);
    expect(listPerspectiveProfiles().map((e) => e.camp)).toEqual([...PERSPECTIVE_ORDER]);
  });

  it('has five entries (three camps and the two Skeptic variants) with identical keys', () => {
    const all = entries();
    expect(all).toHaveLength(5);
    const first = keysOf(all[0][1]);
    for (const [name, p] of all) expect(keysOf(p), name).toEqual(first);
    expect(Object.keys(PERSPECTIVE_PROFILES.profiles.skeptic.variants).sort()).toEqual([...SKEPTIC_VARIANTS].sort());
  });

  it('has every field non-empty and every entry inside the caps', () => {
    for (const [name, p] of entries()) expect(profileProblems(p, name), name).toEqual([]);
  });

  it('carries the confirmed term and subtitle', () => {
    expect(PERSPECTIVE_PROFILE_TERM).toBe('Perspective profile');
    expect(PERSPECTIVE_PROFILE_SUBTITLE).toBe('How this perspective thinks and speaks');
  });

  it('getter returns a camp or a Skeptic variant, and a variant only for the Skeptic', () => {
    expect(getPerspectiveProfile('safetyist')).toBe(PERSPECTIVE_PROFILES.profiles.safetyist);
    expect(getPerspectiveProfile('skeptic', 'critical')).toBe(PERSPECTIVE_PROFILES.profiles.skeptic.variants.critical);
    expect(getPerspectiveProfile('accelerationist', 'critical')).toBe(PERSPECTIVE_PROFILES.profiles.accelerationist);
  });

  it('the cap check catches a broken entry', () => {
    const base = PERSPECTIVE_PROFILES.profiles.safetyist;
    const long = Array.from({ length: 41 }, () => 'w').join(' ');
    expect(profileProblems({ ...base, summary: long }, 'x')).toEqual([expect.stringContaining('summary over 40 words')]);
    expect(profileProblems({ ...base, whatTheyWillNotDo: base.whatTheyWillNotDo.slice(0, 3) }, 'x')).toEqual([expect.stringContaining('must be 4')]);
    expect(profileProblems({ ...base, whoTheyAre: '  ' }, 'x')).toEqual([expect.stringContaining('whoTheyAre is empty')]);
  });
});
