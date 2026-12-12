// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4535 (PI request p/351#29): the debate-context pair (shown when activeTab is 'debate' or
// 'chat') reorders to Chat before Debate, matching the new primary nav order. The other pair
// (Taxonomy, Debate) already matched the new relative order and is unchanged — covered here for
// completeness.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';

const mockTaxonomyStore = {
  activeTab: 'debate' as string,
  setActiveTab: vi.fn(),
  toolbarPanel: null as string | null,
  setToolbarPanel: vi.fn(),
  clearSimilarSearch: vi.fn(),
};
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(() => mockTaxonomyStore, { setState: vi.fn() }),
}));

const { mockBreakpoint } = vi.hoisted(() => ({ mockBreakpoint: { value: 'phone' as string } }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => mockBreakpoint.value }));

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { BottomNav } from './BottomNav';

const before = (a: HTMLElement, b: HTMLElement) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('BottomNav — primary nav order (t/1186, Design t/1186#3: Debate, Ask, Taxonomy, Chat, Op-Ed, Search)', () => {
  it('shows Debate before Chat in the debate-context pair, then Search, then More', () => {
    mockBreakpoint.value = 'phone';
    mockTaxonomyStore.activeTab = 'debate';
    renderWithTopic(<BottomNav />);
    const debate = screen.getByRole('button', { name: /Debate/ });
    const chat = screen.getByRole('button', { name: /Chat/ });
    const search = screen.getByRole('button', { name: /Search/ });
    const more = screen.getByRole('button', { name: /More/ });
    expect(before(debate, chat)).toBe(true);
    expect(before(chat, search)).toBe(true);
    expect(before(search, more)).toBe(true);
  });

  it('shows Debate before Taxonomy in the non-debate-context pair, then Search, then More', () => {
    mockBreakpoint.value = 'tablet'; // !isPhone, so the Debate button in this branch is shown
    mockTaxonomyStore.activeTab = 'accelerationist';
    renderWithTopic(<BottomNav />);
    const debate = screen.getByRole('button', { name: /Debate/ });
    const taxonomy = screen.getByRole('button', { name: /Taxonomy/ });
    const search = screen.getByRole('button', { name: /Search/ });
    const more = screen.getByRole('button', { name: /More/ });
    expect(before(debate, taxonomy)).toBe(true);
    expect(before(taxonomy, search)).toBe(true);
    expect(before(search, more)).toBe(true);
  });
});

describe('BottomNav — the Taxonomy item is active on the perspective tabs OF THE TOPIC (t/1970 S1)', () => {
  const swappedTopic = () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'swap-topic' };
    manifest.camps = manifest.camps.slice(1); // no accelerationist
    return createTopicContext(manifest, { packRoot: '<test>' });
  };
  const taxonomyItem = () => screen.getByRole('button', { name: /Taxonomy/ });

  it('built-in topic: a perspective tab makes Taxonomy active, Situations does not', () => {
    mockBreakpoint.value = 'phone';
    mockTaxonomyStore.activeTab = 'accelerationist';
    const { unmount } = renderWithTopic(<BottomNav />);
    expect(taxonomyItem().className).toContain('active');
    unmount();
    mockTaxonomyStore.activeTab = 'situations';
    renderWithTopic(<BottomNav />);
    expect(taxonomyItem().className).not.toContain('active');
  });

  it('a topic without that camp: the same tab no longer makes Taxonomy active; a camp it has does', () => {
    mockBreakpoint.value = 'tablet';
    mockTaxonomyStore.activeTab = 'accelerationist';
    const { unmount } = renderWithTopic(<BottomNav />, swappedTopic());
    expect(taxonomyItem().className).not.toContain('active');
    unmount();
    mockTaxonomyStore.activeTab = 'safetyist';
    renderWithTopic(<BottomNav />, swappedTopic());
    expect(taxonomyItem().className).toContain('active');
  });
});
