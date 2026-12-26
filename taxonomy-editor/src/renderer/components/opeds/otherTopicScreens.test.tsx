// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3349: on a topic other than AI the op-ed and question screens show that topic's camps and starters, never the AI ones.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { OpEdGettingStarted } from './OpEdGettingStarted';
import { OpEdVoiceChips } from './OpEdVoiceChips';
import { topicPovMeta } from './povResolve';
import { InquiryGettingStarted, QUESTION_STARTERS } from '../inquiry/InquiryGettingStarted';

vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => true }));

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: { label: string }[] };
  manifest.id = 'tidal-power';
  manifest.camps[0].label = 'Builders';
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

describe('op-ed and question screens on another topic (t/3349)', () => {
  afterEach(() => { cleanup(); localStorage.clear(); });

  it('offers no op-ed introduction or voices', () => {
    const { container } = renderWithTopic(
      <>
        <OpEdGettingStarted hasNoOpEds onPickStarter={vi.fn()} />
        <OpEdVoiceChips voices={new Set()} orderedVoices={[]} isAnonymous={false} toggleVoice={vi.fn()} />
      </>,
      otherTopic(),
    );
    expect(container.textContent).toBe('');
  });

  it('keeps both on the AI topic', () => {
    renderWithTopic(<OpEdGettingStarted hasNoOpEds onPickStarter={vi.fn()} />);
    expect(screen.getByText('See how each perspective argues a topic')).toBeTruthy();
  });

  it('asks none of the AI questions', () => {
    const { container } = renderWithTopic(<InquiryGettingStarted hasNoQuestions onPickStarter={vi.fn()} />, otherTopic());
    expect(container.textContent).toContain('Builders');
    for (const q of QUESTION_STARTERS) expect(screen.queryByText(q)).toBeNull();
  });

  it("names an op-ed voice with the topic's camp", () => {
    const topic = otherTopic();
    expect(topicPovMeta(topic, topic.camps[0].key).label).toBe('Builders');
    expect(topicPovMeta(topic, topic.camps[0].prefix).label).toBe('Builders');
    expect(topicPovMeta(topic, 'nobody').label).toBe('Unknown');
  });
});
