// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Perspective profiles (PI D-36 A; t/1379, t/1387, t/1397): the plain-language profile of each perspective.
 *
 * The WORDS live in `profiles.json`, which Comp-Linguist owns and regenerates: change wording there only through
 * them. This module is the thin typed reader every surface imports (the profile dialog t/1384, the Home strip
 * t/1385, the perspective card t/1386). Text is verbatim; nothing here edits it.
 */

import { BUILTIN_AI_CONTEXT, type TopicContext } from '../../topic/browser.js';
import data from './profiles.json' with { type: 'json' };

/** The three perspectives, in the fixed order every surface shows them (no camp reads as the default). */
export const PERSPECTIVE_ORDER = ['accelerationist', 'safetyist', 'skeptic'] as const;
export type PerspectiveCamp = (typeof PERSPECTIVE_ORDER)[number];

export const SKEPTIC_VARIANTS = ['critical', 'institutional'] as const;
export type SkepticVariant = (typeof SKEPTIC_VARIANTS)[number];

/** One profile: a camp, or a variant of the Skeptic. The honesty line is stored in full on every entry. */
export interface PerspectiveProfile {
  /** Card summary, 34 to 40 words: what they believe and want. */
  summary: string;
  /** One line on how they argue. */
  howTheyArgueLine: string;
  whoTheyAre: string;
  whatTheyCareAbout: string;
  howTheyArgue: string;
  /** The sample question; label it 'How they might put it'. */
  howTheyMightPutIt: string;
  /** Exactly 4. */
  whatTheyWillNotDo: string[];
  /** Exactly 3. */
  whereTheyCanShift: string[];
  /** One to two sentences, for the popover. */
  popoverSummary: string;
  honesty: string;
}

export type SkepticProfile = PerspectiveProfile & { variants: Record<SkepticVariant, PerspectiveProfile> };

export interface PerspectiveProfilesFile {
  version: number;
  /** 'Perspective profile': the user-facing term. 'Soul document' stays in Advanced view and developer Help. */
  term: string;
  /** 'How this perspective thinks and speaks'. */
  subtitle: string;
  owner: string;
  order: PerspectiveCamp[];
  profiles: { accelerationist: PerspectiveProfile; safetyist: PerspectiveProfile; skeptic: SkepticProfile };
}

export const PERSPECTIVE_PROFILES = data as PerspectiveProfilesFile;

/** The user-facing term and its subtitle. */
export const PERSPECTIVE_PROFILE_TERM: string = PERSPECTIVE_PROFILES.term;
export const PERSPECTIVE_PROFILE_SUBTITLE: string = PERSPECTIVE_PROFILES.subtitle;

/** The profile for a camp. For the Skeptic, pass a variant to get that variant's profile. */
export function getPerspectiveProfile(camp: PerspectiveCamp, variant?: SkepticVariant): PerspectiveProfile {
  const p = PERSPECTIVE_PROFILES.profiles[camp];
  return camp === 'skeptic' && variant ? (p as SkepticProfile).variants[variant] : p;
}

/** The profiles in the fixed display order (camps only; variants are reached through the getter). */
export function listPerspectiveProfiles(): { camp: PerspectiveCamp; profile: PerspectiveProfile }[] {
  return PERSPECTIVE_ORDER.map((camp) => ({ camp, profile: PERSPECTIVE_PROFILES.profiles[camp] }));
}

const wordCount = (s: string): number => s.split(/\s+/).filter((w) => w !== '').length;
const listWords = (a: readonly string[]): number => a.reduce((n, s) => n + wordCount(s), 0);

/** The caps on one profile (Design t/1384#1, CL t/1384#2). Returns the problems found; empty means it passes. */
export function profileProblems(p: PerspectiveProfile, name: string): string[] {
  const out: string[] = [];
  const need = (ok: boolean, what: string): void => {
    if (!ok) out.push(`${name}: ${what}`);
  };
  for (const k of ['summary', 'howTheyArgueLine', 'whoTheyAre', 'whatTheyCareAbout', 'howTheyArgue', 'howTheyMightPutIt', 'popoverSummary', 'honesty'] as const) {
    need(typeof p[k] === 'string' && p[k].trim() !== '', `${k} is empty`);
  }
  need(p.whatTheyWillNotDo?.length === 4 && p.whatTheyWillNotDo.every((s) => s.trim() !== ''), 'whatTheyWillNotDo must be 4 non-empty items');
  need(p.whereTheyCanShift?.length === 3 && p.whereTheyCanShift.every((s) => s.trim() !== ''), 'whereTheyCanShift must be 3 non-empty items');
  need(wordCount(p.summary) <= 40, `summary over 40 words (${wordCount(p.summary)})`);
  need(wordCount(p.howTheyArgueLine) <= 30, `howTheyArgueLine over 30 words (${wordCount(p.howTheyArgueLine)})`);
  const sections: [string, number][] = [
    ['whoTheyAre', wordCount(p.whoTheyAre)],
    ['whatTheyCareAbout', wordCount(p.whatTheyCareAbout)],
    ['howTheyArgue + howTheyMightPutIt', wordCount(p.howTheyArgue) + wordCount(p.howTheyMightPutIt)],
    ['whatTheyWillNotDo', listWords(p.whatTheyWillNotDo ?? [])],
    ['whereTheyCanShift', listWords(p.whereTheyCanShift ?? [])],
  ];
  for (const [s, n] of sections) need(n <= 70, `section ${s} over 70 words (${n})`);
  const body = sections.reduce((n, [, c]) => n + c, 0) + wordCount(p.honesty);
  need(body <= 420, `profile over 420 words (${body})`);
  return out;
}

/** What a surface shows for one topic: the profiles in the topic's camp order, and where they came from. */
export interface TopicPerspectiveProfiles {
  readonly source: 'pack' | 'builtin-ai-fallback';
  readonly term: string;
  readonly subtitle: string;
  readonly list: readonly { camp: string; profile: PerspectiveProfile & { variants?: Readonly<Record<string, PerspectiveProfile>> } }[];
}

/**
 * The perspective profiles of a topic (t/2758 b, PA ruling t/2758#12). The pack's `perspectiveProfiles` wording slot where it has one; the built-in AI topic,
 * when its pack has none, gets today's `profiles.json` through a WARN `PACK_CONTENT_FALLBACK kind=profiles topic=<id>` (the caller passes `warn` once per
 * process and topic). Another topic with no slot gets undefined: no profile surfaces, never the AI text. The envelope (term, subtitle) stays in code.
 */
export function resolvePerspectiveProfiles(ctx: TopicContext, warn?: (message: string) => void): TopicPerspectiveProfiles | undefined {
  const slot = ctx.wording('perspectiveProfiles');
  if (slot) return { source: 'pack', term: PERSPECTIVE_PROFILE_TERM, subtitle: PERSPECTIVE_PROFILE_SUBTITLE, list: ctx.campKeys.map((camp) => ({ camp, profile: slot[camp] })) };
  if (ctx.id !== BUILTIN_AI_CONTEXT.id) return undefined;
  warn?.(`PACK_CONTENT_FALLBACK kind=profiles topic=${ctx.id}: the pack has no perspectiveProfiles slot; using the built-in AI profiles`);
  return { source: 'builtin-ai-fallback', term: PERSPECTIVE_PROFILE_TERM, subtitle: PERSPECTIVE_PROFILE_SUBTITLE, list: listPerspectiveProfiles() };
}
