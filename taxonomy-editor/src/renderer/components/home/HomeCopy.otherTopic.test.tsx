// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3130: on a topic other than AI, the front page and the two getting-started cards show that topic's words (the pack's, else the neutral wording) and no AI copy.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { BUILTIN_AI_MANIFEST, createTopicContext } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';

vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => null }));
vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));

import { HomeHero } from './HomeHero';
import { HomePerspectives, HomeMoreWays, HomePersonas } from './HomeSections';
import { HomeStatusStrip } from './HomeStatusStrip';
import { ChatGettingStarted } from '../chat/ChatGettingStarted';
import { DebateGettingStarted } from '../debate/DebateGettingStarted';

const base = BUILTIN_AI_MANIFEST.camps[0];
const manifest = {
  ...structuredClone(BUILTIN_AI_MANIFEST),
  topic: { ...structuredClone(BUILTIN_AI_MANIFEST.topic), id: 'tidal-power', name: 'Tidal Power', issue: 'Whether to build the barrage', summary: 'Whether to build the barrage.' },
  camps: [
    { ...base, key: 'builder', prefix: 'bld', label: 'Builder' },
    { ...base, key: 'steward', prefix: 'stw', label: 'Steward' },
  ],
};
const bare = createTopicContext(manifest, { packRoot: '<fixture>' });
const withPack = createTopicContext(manifest, {
  packRoot: '<fixture>',
  intro: { sampleQuestion: 'Should the barrage be built?', voices: { builder: 'Build it now.', steward: 'Count the birds first.' }, starters: ['Who pays for the barrage?'] },
});

const AI_WORDS = /\bAI\b|Accelerationist|Safetyist|Skeptic|frontier|alignment/;
// 'AI key' and 'AI voices' are the app's own words, not the AI topic's copy.
const topicWords = (text: string) => text.replace(/AI (key|voices)/g, '');
const screens = () => (
  <>
    <HomeStatusStrip onDebate={() => {}} />
    <HomeHero />
    <HomePerspectives />
    <HomeMoreWays />
    <HomePersonas onDebate={() => {}} />
    <ChatGettingStarted hasNoChats onPickStarter={() => {}} />
    <DebateGettingStarted hasNoDebates onPickStarter={() => {}} />
  </>
);

describe('intro copy on another topic (t/3130)', () => {
  afterEach(cleanup);

  it('shows the neutral wording and invents no voices or audiences', () => {
    const { container } = renderWithTopic(screens(), bare);
    const text = container.textContent ?? '';
    expect(text).toContain('Ask anything about Tidal Power');
    expect(text).toContain('Where do the perspectives on Tidal Power disagree most?');
    // t/3756: the Debates card has one heading for every topic, this topic's camp names, and no name for another project's taxonomy.
    expect(text).toContain('How it works');
    expect(text).toContain('Builder and Steward AI voices argue a motion');
    expect(text).toContain("grounded in this project's taxonomy.");
    expect(text).not.toContain("Rosetta's"); // the app's own name stays
    expect(text).not.toContain('Meet the perspectives');
    expect(text).not.toContain('What would I use it for?');
    expect(topicWords(text)).not.toMatch(AI_WORDS);
    expect(container.querySelector('textarea')?.placeholder).not.toMatch(AI_WORDS);
  });

  it('shows the pack’s own question, voices and starters where it has them', () => {
    const { container } = renderWithTopic(screens(), withPack);
    const text = container.textContent ?? '';
    for (const own of ['Should the barrage be built?', 'Build it now.', 'Count the birds first.', 'Who pays for the barrage?']) expect(text).toContain(own);
    expect(topicWords(text)).not.toMatch(AI_WORDS);
  });
});
