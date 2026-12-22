// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The Rosetta Stone hero copy, shared by the server's login page (taxonomy-editor/src/server/loginPage.ts)
// and the renderer's intro tour (taxonomy-editor/src/renderer/components/OnboardingTour.tsx) so the two never
// drift (t/4183). It lives in lib because depcruise forbids both renderer→server and server→renderer imports.
// Plain strings only: each consumer does its own escaping and styling (POV colours come from povMeta).

// The POV keys are spelled out rather than imported from povMeta, so the server build (which type-checks
// everything this file pulls in) doesn't drag lib/debate in with it. They match povMeta's PovKey.
import { PRODUCT_NAME } from './productName.js';

type IntroPov = 'accelerationist' | 'safetyist' | 'skeptic';

// t/4632: the PI asked to remove the eyebrow from both consumers' display. Kept exported rather
// than deleted — taxonomy-editor/src/server/loginPage.ts (ServerAPI, t/4638) still imports it as
// of this commit; t/4638 drops that import in its own PR. Remove this export once both land.
export const INTRO_EYEBROW = 'AI Triad Research';
export const INTRO_TITLE = PRODUCT_NAME;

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
// wording of our own. Step 3 is the post-t/1196 wording (Documentation t/1190#4, CL-approved; t/1192). Plain strings:
// each consumer escapes and styles them.

/** The Home introduction (59 words: the approved 60 had an AI prefix on the product name; D-232 drops it; Comp-Linguist and Documentation read the changed sentence, t/2829). */
export const HOME_INTRO =
  `${PRODUCT_NAME} helps you understand the AI policy debate, not just pick a side. ` +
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
  { title: 'Explore', text: "Follow a side's main points to the positions it drew on and the source documents recorded for them." },
];

/** Specimen link text, then the call to action shown after it. */
export const HOME_SPECIMEN_LINK = 'See a real debate between the three perspectives';
export const HOME_ASK_YOUR_OWN = 'Now ask your own question';

// ── t/1488 (t/1487 home redesign): the new home page's copy ──
// Typed character for character from the PI-approved spec (home-redesign-issue.md, "What to build"); nothing here is wording of
// our own. The names are the cross-owner contract fixed by the TL on t/1487#2. The test pins every string. Quotes and
// apostrophes are the curly forms where the spec has them.

/** The closing line's second sentence. The home page renders INTRO_CODA, a space, then this; the login page keeps INTRO_CODA alone. */
export const HOME_CODA_BDI = 'Each camp is modeled as a set of Beliefs, Desires and Intentions drawn from the literature.';

export const HOME_HERO_TITLE = 'Three camps argue about AI. They rarely hear each other.';
export const HOME_HERO_BODY =
  'Put a policy question, a draft or an article in front of an Accelerationist, a Safetyist and a Skeptic. ' +
  'They argue it out over structured rounds, and you see where they agree, where they split, and what would settle it. ' +
  'The goal is not to provide answers. The goal is to provoke thinking.';
/** The label of the debate textarea. */
export const HOME_HERO_LABEL = 'What should they debate?';
export const HOME_HERO_PLACEHOLDER = 'e.g. Should AI companies be legally liable for harms their models cause?';

/** The three starter chips under "Try:", in order. Clicking one fills the textarea with its text. */
export const HOME_STARTER_CHIPS: readonly string[] = [
  'Should labs self-regulate or face binding rules?',
  'Will AI mostly displace or create jobs?',
  'Should open-source model weights be restricted?',
];

export interface HomePersona {
  /** The toggle button's text. */
  label: string;
  /** The sentence shown when the button is selected. */
  sentence: string;
  /** The button that scrolls to the debate box. */
  cta: string;
}

/** The seven "What would I use it for?" personas, in the spec's order. The FIRST ("Policy staff") is the default selection. */
export const HOME_PERSONAS: readonly HomePersona[] = [
  { label: 'Policy staff', sentence: 'Steelman a draft policy from three adversarial viewpoints before it is introduced.', cta: 'Debate my draft' },
  { label: 'Journalists', sentence: 'Get balanced framing for a story, with sourced claims for each point of view.', cta: 'Debate my story' },
  { label: 'Researchers', sentence: 'Trace a claim across all three camps back to its source documents, or download the raw data.', cta: 'Debate a claim' },
  { label: 'Think tanks', sentence: 'Stress-test a position paper against the debate engine before it is published.', cta: 'Debate my paper' },
  { label: 'AI lab policy teams', sentence: 'Pressure-test a governance proposal against external critique before it reaches legal or comms.', cta: 'Debate my proposal' },
  { label: 'Educators', sentence: 'Teach structured argument with positions grounded in the literature, not invented pro and con lists.', cta: 'Debate a class topic' },
  { label: 'Grant-makers', sentence: 'Evaluate a funding thesis against the strongest counterarguments in the field.', cta: 'Debate my thesis' },
];

export interface HomeMoreWay {
  title: string;
  body: string;
}

/** The three "More ways to work" cards, in the spec's order: Chat, Op-Eds, Taxonomy. */
export const HOME_MORE_WAYS: readonly HomeMoreWay[] = [
  { title: 'Chat with one camp', body: 'Go deep with a single perspective: brainstorm with it, learn its reasoning, or work through a decision.' },
  { title: 'Draft op-eds', body: 'See how each camp would argue your topic in print, at the length and framing of a named outlet.' },
  { title: 'Explore the taxonomy', body: "Browse each camp's Beliefs, Desires and Intentions, with related positions and source evidence." },
];
