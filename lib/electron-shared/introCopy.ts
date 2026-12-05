// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The AI Rosetta Stone hero copy, shared by the server's login page (taxonomy-editor/src/server/loginPage.ts)
// and the renderer's intro tour (taxonomy-editor/src/renderer/components/OnboardingTour.tsx) so the two never
// drift (t/4183). It lives in lib because depcruise forbids both renderer→server and server→renderer imports.
// Plain strings only: each consumer does its own escaping and styling (POV colours come from povMeta).

// The POV keys are spelled out rather than imported from povMeta, so the server build (which type-checks
// everything this file pulls in) doesn't drag lib/debate in with it. They match povMeta's PovKey.
type IntroPov = 'accelerationist' | 'safetyist' | 'skeptic';

// t/4632: the PI asked to remove the eyebrow from both consumers' display. Kept exported rather
// than deleted — taxonomy-editor/src/server/loginPage.ts (ServerAPI, t/4638) still imports it as
// of this commit; t/4638 drops that import in its own PR. Remove this export once both land.
export const INTRO_EYEBROW = 'AI Triad Research';
export const INTRO_TITLE = 'AI Rosetta Stone';

/** A run of copy, optionally rendered bold. Each consumer escapes `text` and wraps `strong`
 *  segments in its own markup (`<strong>` in React / HTML) — this file holds plain strings only. */
export interface IntroSegment {
  text: string;
  strong?: boolean;
}

/** t/4632 (t/4739: caps → bold): closing line below the Skeptic row in the specimen card. */
export const INTRO_CODA: readonly IntroSegment[] = [
  { text: 'The issue isn’t ' },
  { text: 'what', strong: true },
  { text: ' was said, but ' },
  { text: 'why', strong: true },
  { text: '.' },
];

/** The tagline for both the login page and the intro tour (PI wording, t/4183; caps → bold,
 *  t/4739), one entry per line. */
export const INTRO_TAGLINE_LINES: readonly (readonly IntroSegment[])[] = [
  [
    { text: 'The goal is ' },
    { text: 'not', strong: true },
    { text: ' to ' },
    { text: 'provide answers', strong: true },
    { text: '.' },
  ],
  [
    { text: 'The goal is to ' },
    { text: 'provoke thinking', strong: true },
    { text: '.' },
  ],
];

export const INTRO_QUESTION = 'Should frontier AI development slow down?';

export interface IntroVoice {
  pov: IntroPov;
  line: string;
}

/** One answer per POV to INTRO_QUESTION, in display order. */
export const INTRO_VOICES: readonly IntroVoice[] = [
  { pov: 'accelerationist', line: 'Slowing down surrenders the benefits to whoever doesn’t.' },
  { pov: 'safetyist', line: 'Speed without verification is how we lose control.' },
  { pov: 'skeptic', line: 'First show me evidence the premise holds.' },
];

// ── t/1193 (t/1178 Home): the approved Home introduction, how-it-works steps and specimen link text ──
// The words are Documentation's, final in t/1190#4 and approved by the PI and Comp-Linguist; nothing here is
// wording of our own. Step 3 is the version that is true TODAY ('recorded' because a source is not recorded for
// every position). When t/1196 ships, Documentation supplies the replacement (HOME_HOW_IT_WORKS_STEP_3_AFTER_T1196
// is deliberately not defined here yet). Plain strings: each consumer escapes and styles them.

/** The Home introduction (60 words). */
export const HOME_INTRO =
  'AI Rosetta Stone helps you understand the AI policy debate, not just pick a side. ' +
  'Ask a question and see how three perspectives, Accelerationist, Safetyist and Skeptic, would argue it from ' +
  'positions drawn from published sources. See where they agree, where they truly disagree, and why. ' +
  'The aim is not to hand you a verdict. It is to provoke thinking.';

export interface HomeStep {
  /** The bold lead word, e.g. "Ask". */
  title: string;
  /** The rest of the step. */
  text: string;
}

/** The three how-it-works steps, in order. */
export const HOME_HOW_IT_WORKS: readonly HomeStep[] = [
  { title: 'Ask', text: 'Pick a question about AI policy, or write your own.' },
  {
    title: 'Compare',
    text:
      'Three perspectives answer, each argued from positions drawn from published AI policy and safety writing. ' +
      'See where they agree, where they truly disagree, and where they talk past each other.',
  },
  { title: 'Explore', text: "Open a perspective's taxonomy to see the sources recorded for its positions." },
];

/** Specimen link text, then the call to action shown after it. */
export const HOME_SPECIMEN_LINK = 'See how three perspectives argued a similar question';
export const HOME_ASK_YOUR_OWN = 'Now ask your own question';
