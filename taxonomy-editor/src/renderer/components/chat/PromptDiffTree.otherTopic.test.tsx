// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3353: PromptDiffTree entry rows name the topic on screen's seats — a pack topic shows
// its camps, never the AI's; persona aliases still resolve under any topic.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import type { DebateSession } from '../../types/debate';

vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));

import { PromptDiffTree } from './PromptDiffTree';

// A two-camp pack topic (the fixture pattern from NodeDetailSteelmanTab.camps.test.tsx).
const twoCampTopic = () => {
  const { compat: _aiCompat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as ReturnType<typeof toPublicTopic> & { compat?: unknown }; // another topic has no AI field names
  const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', prefix: i === 0 ? 'utl' : 'reg', label: i === 0 ? 'Utilities' : 'Regulators' }));
  return createPageTopicContext('energy-policy', { ...form, camps });
};

const debateWith = (speakers: string[]): DebateSession => ({
  id: 'deb-1',
  title: 'T',
  phase: 'debate',
  active_povers: speakers,
  transcript: speakers.map((speaker, i) => ({
    id: `e${i + 1}`, type: i === 0 ? 'opening' : 'statement', speaker, content: 'x', timestamp: 't', taxonomy_refs: [],
  })),
} as unknown as DebateSession);

describe('PromptDiffTree entry rows under the topic (t/3353)', () => {
  afterEach(cleanup);

  it('names the built-in topic\'s camps', () => {
    render(<PromptDiffTree debate={debateWith(['accelerationist', 'safetyist', 'skeptic'])} focusedEntryId={null} onSelectNode={() => {}} />, { wrapper: topicWrapper() });
    expect(screen.getByText('Accelerationist')).toBeTruthy();
    expect(screen.getByText('Safetyist')).toBeTruthy();
    expect(screen.getByText('Skeptic')).toBeTruthy();
  });

  it('names a pack topic\'s own camps, not the AI\'s', () => {
    render(<PromptDiffTree debate={debateWith(['utilities', 'regulators'])} focusedEntryId={null} onSelectNode={() => {}} />, { wrapper: topicWrapper(twoCampTopic()) });
    expect(screen.getByText('Utilities')).toBeTruthy();
    expect(screen.getByText('Regulators')).toBeTruthy();
    expect(screen.queryByText('Accelerationist')).toBeNull();
  });

  it('still resolves persona aliases under any topic', () => {
    // prometheus→accelerationist, cassandra→skeptic: the alias table resolves first, and a
    // pack topic has no seat for an AI camp id, so the resolved camp label is the fallback.
    render(<PromptDiffTree debate={debateWith(['prometheus', 'cassandra'])} focusedEntryId={null} onSelectNode={() => {}} />, { wrapper: topicWrapper(twoCampTopic()) });
    expect(screen.getByText('Accelerationist')).toBeTruthy();
    expect(screen.getByText('Skeptic')).toBeTruthy();
  });
});