// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, checkWording, createTopicContext, parseTopicManifest } from '../../topic/browser.js';
import BUILTIN_AI_MANIFEST from '../../topic/builtin-ai-manifest.json' with { type: 'json' };
import {
  PERSPECTIVE_ORDER,
  PERSPECTIVE_PROFILES,
  PERSPECTIVE_PROFILE_SUBTITLE,
  PERSPECTIVE_PROFILE_TERM,
  SKEPTIC_VARIANTS,
  getPerspectiveProfile,
  listPerspectiveProfiles,
  profileProblems,
  resolvePerspectiveProfiles,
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

describe('profileProblems: each cap passes AT the cap and fails ONE word over it (t/1469, Quality p/40 item 1)', () => {
  const w = (n: number): string => Array.from({ length: n }, () => 'w').join(' ');
  const split = (n: number, parts: number): string[] => Array.from({ length: parts }, (_, i) => w(Math.floor(n / parts) + (i < n % parts ? 1 : 0)));
  /** A valid profile with every field tiny, so a test sets only the field under test. */
  const tiny = (): PerspectiveProfile => ({
    ...PERSPECTIVE_PROFILES.profiles.safetyist,
    summary: 'w', howTheyArgueLine: 'w', whoTheyAre: 'w', whatTheyCareAbout: 'w', howTheyArgue: 'w', howTheyMightPutIt: 'w', popoverSummary: 'w', honesty: 'w',
    whatTheyWillNotDo: ['w', 'w', 'w', 'w'], whereTheyCanShift: ['w', 'w', 'w'],
  });
  const problems = (over: Partial<PerspectiveProfile>): string[] => profileProblems({ ...tiny(), ...over }, 'x');

  it('the tiny base is valid', () => expect(problems({})).toEqual([]));

  const cases: [string, (n: number) => Partial<PerspectiveProfile>, number, string][] = [
    ['summary', (n) => ({ summary: w(n) }), 40, 'summary over 40 words'],
    ['howTheyArgueLine', (n) => ({ howTheyArgueLine: w(n) }), 30, 'howTheyArgueLine over 30 words'],
    ['whoTheyAre', (n) => ({ whoTheyAre: w(n) }), 70, 'section whoTheyAre over 70 words'],
    ['whatTheyCareAbout', (n) => ({ whatTheyCareAbout: w(n) }), 70, 'section whatTheyCareAbout over 70 words'],
    ['howTheyArgue + howTheyMightPutIt', (n) => ({ howTheyArgue: w(Math.ceil(n / 2)), howTheyMightPutIt: w(Math.floor(n / 2)) }), 70, 'section howTheyArgue + howTheyMightPutIt over 70 words'],
    ['whatTheyWillNotDo', (n) => ({ whatTheyWillNotDo: split(n, 4) }), 70, 'section whatTheyWillNotDo over 70 words'],
    ['whereTheyCanShift', (n) => ({ whereTheyCanShift: split(n, 3) }), 70, 'section whereTheyCanShift over 70 words'],
  ];
  for (const [name, make, cap, message] of cases) {
    it(`${name}: ${cap} words pass, ${cap + 1} fail`, () => {
      expect(problems(make(cap))).toEqual([]);
      expect(problems(make(cap + 1))).toEqual([expect.stringContaining(message)]);
    });
  }

  it('the whole profile: 420 words pass, 421 fail (five sections at 70 plus the honesty note)', () => {
    const full = (honesty: number): Partial<PerspectiveProfile> => ({
      whoTheyAre: w(70), whatTheyCareAbout: w(70), howTheyArgue: w(35), howTheyMightPutIt: w(35), whatTheyWillNotDo: split(70, 4), whereTheyCanShift: split(70, 3), honesty: w(honesty),
    });
    expect(problems(full(70))).toEqual([]);
    expect(problems(full(71))).toEqual([expect.stringContaining('profile over 420 words (421)')]);
  });

  it('the list rules need exactly 4 and exactly 3 non-empty items, not more', () => {
    expect(problems({ whatTheyWillNotDo: ['w', 'w', 'w', 'w', 'w'] })).toEqual([expect.stringContaining('whatTheyWillNotDo must be 4')]);
    expect(problems({ whereTheyCanShift: ['w', 'w', 'w', 'w'] })).toEqual([expect.stringContaining('whereTheyCanShift must be 3')]);
    expect(problems({ whereTheyCanShift: ['w', ' ', 'w'] })).toEqual([expect.stringContaining('whereTheyCanShift must be 3')]);
  });
});

// t/2758 b: the AI profiles pass the wording slot's own check (the pin before t/2752 writes the AI pack's wording file), and the resolver's three outcomes.
describe('perspectiveProfiles as a wording slot', () => {
  const facts = { campKeys: BUILTIN_AI_CONTEXT.campKeys, prefixes: BUILTIN_AI_CONTEXT.camps.map((c) => c.prefix), variants: { skeptic: [...SKEPTIC_VARIANTS] } };
  it('checkWording accepts the AI profiles exactly as profiles.json holds them', () => {
    expect(checkWording({ wordingFormat: 1, slots: { perspectiveProfiles: PERSPECTIVE_PROFILES.profiles } }, facts)).toEqual([]);
  });
  it('the built-in AI topic with no slot falls back with one WARN naming kind=profiles; another topic gets none', () => {
    const warn = vi.fn();
    const out = resolvePerspectiveProfiles(BUILTIN_AI_CONTEXT, warn);
    expect(out?.source).toBe('builtin-ai-fallback');
    expect(out?.list.map((e) => e.camp)).toEqual([...PERSPECTIVE_ORDER]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('PACK_CONTENT_FALLBACK kind=profiles');
    const other = createTopicContext(parseTopicManifest({ ...JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)), topic: { ...BUILTIN_AI_MANIFEST.topic, id: 'other-topic' }, compat: undefined }, 'test'), { packRoot: '/x' });
    expect(resolvePerspectiveProfiles(other, warn)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it('a pack with the slot is served in the topic camp order, without a warning', () => {
    const warn = vi.fn();
    const ctx = createTopicContext(BUILTIN_AI_CONTEXT.manifest as never, { packRoot: '/x', wording: { perspectiveProfiles: PERSPECTIVE_PROFILES.profiles as never } });
    const out = resolvePerspectiveProfiles(ctx, warn);
    expect(out?.source).toBe('pack');
    expect(warn).not.toHaveBeenCalled();
  });
});
