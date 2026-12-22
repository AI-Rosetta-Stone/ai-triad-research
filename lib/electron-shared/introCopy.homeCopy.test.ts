// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import {
  HOME_INTRO, HOME_HOW_IT_WORKS, HOME_SPECIMEN_LINK, HOME_ASK_YOUR_OWN, INTRO_TITLE, INTRO_QUESTION,
  INTRO_CODA, INTRO_VOICES, HOME_CODA_BDI, HOME_HERO_TITLE, HOME_HERO_BODY, HOME_HERO_LABEL, HOME_HERO_PLACEHOLDER,
  HOME_STARTER_CHIPS, HOME_PERSONAS, HOME_MORE_WAYS,
} from './introCopy.js';

// The approved text (t/1190#4, Documentation; PI and Comp-Linguist approved). Typed out here on purpose: the test
// pins the words, so a change to the copy has to change this file too and is seen in review.
describe('Home copy (t/1193): matches the approved text', () => {
  it('the introduction is the approved words with the product name Rosetta Stone (59 words: the approved 60 had "AI Rosetta Stone", D-232)', () => {
    expect(HOME_INTRO).toBe(
      'Rosetta Stone helps you understand the AI policy debate, not just pick a side. Ask a question and see how ' +
        'three perspectives, Accelerationist, Safetyist and Skeptic, would argue it from positions drawn from published ' +
        'sources. See where they agree, where they truly disagree, and why. The aim is not to hand you a verdict. It is ' +
        'to provoke thinking.',
    );
    expect(HOME_INTRO.split(/\s+/)).toHaveLength(59);
  });

  it('the three steps are Ask, Compare, Explore, with the approved wording (step 3 is the true-today version)', () => {
    expect(HOME_HOW_IT_WORKS).toEqual([
      { title: 'Ask', text: 'Pick a question about AI policy, or write your own.' },
      {
        title: 'Compare',
        text: 'Three perspectives answer, each argued from positions drawn from published AI policy and safety writing. See where they agree, where they truly disagree, and where they talk past each other.',
      },
      { title: 'Explore', text: "Follow a side's main points to the positions it drew on and the source documents recorded for them." },
    ]);
  });

  it('the specimen link text and the call to action are the approved strings', () => {
    expect(HOME_SPECIMEN_LINK).toBe('See a real debate between the three perspectives');
    expect(HOME_ASK_YOUR_OWN).toBe('Now ask your own question');
  });

  it('never claims more than the data holds: no "every claim", no "quoted"', () => {
    const all = [HOME_INTRO, ...HOME_HOW_IT_WORKS.map((s) => s.text)].join(' ').toLowerCase();
    expect(all).not.toMatch(/every claim|quoted|each claim/);
  });

  it('the existing exports are unchanged', () => {
    expect(INTRO_TITLE).toBe('Rosetta Stone');
    expect(INTRO_QUESTION).toBe('Should frontier AI development slow down?');
  });
});

// t/1488 (t/1487 home redesign): the new home page's copy, typed out from the PI-approved spec (home-redesign-issue.md).
describe('New home page copy (t/1488): matches the spec character for character', () => {
  it('the closing line is INTRO_CODA (unchanged, for the login page) plus the BDI sentence', () => {
    const coda = INTRO_CODA.map((s) => s.text).join('');
    expect(coda).toBe('The issue isn’t what was said, but why.');
    expect(HOME_CODA_BDI).toBe('Each camp is modeled as a set of Beliefs, Desires and Intentions drawn from the literature.');
    expect(`${coda} ${HOME_CODA_BDI}`).toBe('The issue isn’t what was said, but why. Each camp is modeled as a set of Beliefs, Desires and Intentions drawn from the literature.');
  });

  it('the hero: H1, paragraph, textarea label and placeholder', () => {
    expect(HOME_HERO_TITLE).toBe('Three camps argue about AI. They rarely hear each other.');
    expect(HOME_HERO_BODY).toBe(
      'Put a policy question, a draft or an article in front of an Accelerationist, a Safetyist and a Skeptic. They argue it out over structured rounds, and you see where they agree, where they split, and what would settle it. The goal is not to provide answers. The goal is to provoke thinking.',
    );
    expect(HOME_HERO_LABEL).toBe('What should they debate?');
    expect(HOME_HERO_PLACEHOLDER).toBe('e.g. Should AI companies be legally liable for harms their models cause?');
  });

  it('the three starter chips, in order', () => {
    expect(HOME_STARTER_CHIPS).toEqual([
      'Should labs self-regulate or face binding rules?',
      'Will AI mostly displace or create jobs?',
      'Should open-source model weights be restricted?',
    ]);
  });

  it('the seven personas, in order, with the spec sentence and call to action; the first is the default', () => {
    expect(HOME_PERSONAS).toEqual([
      { label: 'Policy staff', sentence: 'Steelman a draft policy from three adversarial viewpoints before it is introduced.', cta: 'Debate my draft' },
      { label: 'Journalists', sentence: 'Get balanced framing for a story, with sourced claims for each point of view.', cta: 'Debate my story' },
      { label: 'Researchers', sentence: 'Trace a claim across all three camps back to its source documents, or download the raw data.', cta: 'Debate a claim' },
      { label: 'Think tanks', sentence: 'Stress-test a position paper against the debate engine before it is published.', cta: 'Debate my paper' },
      { label: 'AI lab policy teams', sentence: 'Pressure-test a governance proposal against external critique before it reaches legal or comms.', cta: 'Debate my proposal' },
      { label: 'Educators', sentence: 'Teach structured argument with positions grounded in the literature, not invented pro and con lists.', cta: 'Debate a class topic' },
      { label: 'Grant-makers', sentence: 'Evaluate a funding thesis against the strongest counterarguments in the field.', cta: 'Debate my thesis' },
    ]);
    expect(HOME_PERSONAS[0].label).toBe('Policy staff'); // the default selection is the first row, without the spec's "(default)" note
    expect(HOME_PERSONAS.every((p) => !/\(default\)/.test(p.label))).toBe(true);
  });

  it('the three More-ways cards, in order', () => {
    expect(HOME_MORE_WAYS).toEqual([
      { title: 'Chat with one camp', body: 'Go deep with a single perspective: brainstorm with it, learn its reasoning, or work through a decision.' },
      { title: 'Draft op-eds', body: 'See how each camp would argue your topic in print, at the length and framing of a named outlet.' },
      { title: 'Explore the taxonomy', body: "Browse each camp's Beliefs, Desires and Intentions, with related positions and source evidence." },
    ]);
  });

  it('the Meet-the-perspectives copy the spec says to preserve is unchanged (question, three lines)', () => {
    expect(INTRO_QUESTION).toBe('Should frontier AI development slow down?');
    expect(INTRO_VOICES.map((v) => v.line)).toEqual([
      'Slowing down surrenders the benefits to whoever doesn’t.',
      'Speed without verification is how we lose control.',
      'First show me evidence the premise holds.',
    ]);
  });

  it('no Ask a Question wording on the home page copy (the spec bans it there)', () => {
    const all = [HOME_HERO_TITLE, HOME_HERO_BODY, HOME_HERO_LABEL, ...HOME_STARTER_CHIPS, ...HOME_PERSONAS.flatMap((p) => [p.label, p.sentence, p.cta]), ...HOME_MORE_WAYS.flatMap((m) => [m.title, m.body])].join(' ').toLowerCase();
    expect(all).not.toMatch(/ask a question/);
  });
});
