// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3509: another topic's camp keyed `skeptic` shows none of the AI topic's profile, line or tags.

import { describe, it, expect, afterEach } from 'vitest';
import { render, renderHook, screen, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { PovAboutCard } from '../components/taxonomy/PovAboutCard';
import { ProfileLink } from '../components/perspectiveProfile/ProfileLink';
import { useTagRegistry } from '../components/debate/SeatTagPicker';
import { ChatTagPicker } from '../components/chat/ChatTagPicker';
import { InquiryTagPicker } from '../components/inquiry/InquiryTagPicker';
import { PovTagEditor } from '../components/taxonomy/PovTagEditor';
import { povTagOptionsFor } from '../components/shared/ProposalTagEditor';
import { povTagFilterOptions } from '../utils/povTagFilter';
import { povTagMembership } from '../utils/povTagGate';
import { tagRegistryFor } from '../utils/topicTagRegistry';
import { povTagEntries } from '../hooks/useDebateStore/slices/reflectionTagGate';
import { bindDocumentTopic, resetDocumentTopicForTests } from './documentTopic';
import { debaterLine } from '../components/debate/debaterLine';
import { bindDocumentPersonas, resetDocumentPersonasForTests, type TopicPersonas } from './personas';
import type { SeatKey } from './seats';
import { TopicProvider } from './TopicProvider';

const other = { ...BUILTIN_AI_CONTEXT, id: 'tidal-power' } as typeof BUILTIN_AI_CONTEXT;
const on = (topic: typeof BUILTIN_AI_CONTEXT) => ({ children }: { children: ReactNode }) => <TopicProvider topic={topic}>{children}</TopicProvider>;
const everything = () => (
  <>
    <PovAboutCard pov="skeptic" />
    <ProfileLink pov="skeptic" />
    <ChatTagPicker pov="skeptic" seatTag={undefined} onChange={() => {}} />
    <InquiryTagPicker value={undefined} onChange={() => {}} />
    <PovTagEditor pov="skeptic" tags={undefined} readOnly={false} onChange={() => {}} />
  </>
);

afterEach(() => { cleanup(); resetDocumentPersonasForTests(); });

describe('the AI camps\' profiles and tags (t/3509)', () => {
  it('shows nothing of them for a skeptic camp of another topic', () => {
    const view = render(everything(), { wrapper: on(other) });
    expect(view.container.textContent).toBe('');
    expect(screen.queryByRole('button')).toBeNull();
    expect(renderHook(() => useTagRegistry(), { wrapper: on(other) }).result.current).toBeNull();
  });

  it('offers no tag to filter by, propose or save, but shows one a node already carries', () => {
    expect(povTagFilterOptions('skeptic', tagRegistryFor(other))).toEqual([]);
    expect(povTagOptionsFor('skeptic', other)).toEqual([]);
    const tagged = { id: 'skp-beliefs-001', pov_tags: ['critical'] } as never;
    expect(povTagMembership([tagged], {}, tagRegistryFor(other)).errors).toHaveProperty(['nodes.skp-beliefs-001.pov_tags']);
    resetDocumentTopicForTests();
    bindDocumentTopic(other);
    try { expect(povTagEntries('skeptic')).toEqual([]); } finally { resetDocumentTopicForTests(); bindDocumentTopic(BUILTIN_AI_CONTEXT); }
    render(<PovTagEditor pov="skeptic" tags={['critical']} readOnly={false} onChange={() => {}} />, { wrapper: on(other) });
    expect(screen.getByRole('button', { name: 'Remove tag critical' })).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('gives that camp the line from its own persona', () => {
    bindDocumentPersonas({
      kind: 'topic', isBuiltin: false, campKeys: ['skeptic'],
      answer: { personas: { defaults: { skeptic: { label: 'Doubter', pov: 'skeptic', personality: 'Asks what it costs.' } }, variants: {} } } as unknown as TopicPersonas,
    });
    expect(debaterLine('skeptic' as SeatKey, false)).toBe('Asks what it costs.');
  });

  it('leaves the AI topic as it was', () => {
    render(everything(), { wrapper: on(BUILTIN_AI_CONTEXT) });
    expect(screen.getByRole('region', { name: 'About the Skeptic perspective' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Profile: Skeptic' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Add tag' })).toBeTruthy();
    expect(povTagEntries('skeptic').length).toBeGreaterThan(0);
    expect(renderHook(() => useTagRegistry(), { wrapper: on(BUILTIN_AI_CONTEXT) }).result.current).not.toBeNull();
  });
});
