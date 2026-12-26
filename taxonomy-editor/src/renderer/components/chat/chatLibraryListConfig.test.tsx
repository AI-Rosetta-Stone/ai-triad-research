// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4718: camp chip beside each chat's title, My and Community. Tests `rowCampChip` directly
// (mirrors debateLibraryConfig.test.ts's pattern for renderDebateStatus) rather than through a
// full LibraryListPage render, since the chip is the only new logic here — getTitle/filter are
// untouched by this ticket. Quality (#8465 on t/3098): the chip's guard is AI-only (its renderers,
// OpEdCampTags and PerspectiveCard, know only the AI camps), and the two-camp fixture test below
// pins the non-AI-topic scenario; renders still go through a TopicProvider (topic/testing).

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILTIN_AI_MANIFEST, BUILTIN_AI_CONTEXT, createTopicContext, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { rowCampChip, buildChatLibraryListConfig, type ChatLibraryListDeps } from './chatLibraryListConfig';
import { visibleLibraryColumns } from '../shared/libraryColumnVisibility';
import type { ChatSessionSummary } from '../../types/chat';
import type { CommunityChat } from '../../hooks/useCommunityStore';
import { topicWrapper } from '../../topic/testing';

const WithTopic = topicWrapper(); // the built-in AI topic, as the app edge provides

function myRow(overrides: Partial<ChatSessionSummary> = {}): ChatSessionSummary {
  return {
    id: 'c1', title: 'Test chat', created_at: '', updated_at: '',
    mode: 'inform', pover: 'accelerationist', ...overrides,
  };
}

function communityRow(overrides: Partial<CommunityChat> = {}): CommunityChat {
  return { id: 'c2', title: 'Community chat', created_at: '', updated_at: '', ...overrides };
}

describe('rowCampChip (t/1307: ACC/SAF/SKP tag, as in the Op-Ed Studies table)', () => {
  it('renders the short tag with the full camp name as title and accessible text, per POV, on My', () => {
    const cases: [ChatSessionSummary['pover'], string, string, string][] = [
      ['accelerationist', 'acc', 'Acc', 'Accelerationist'],
      ['safetyist', 'saf', 'Saf', 'Safetyist'],
      ['skeptic', 'skp', 'Skp', 'Skeptic'],
    ];
    for (const [pover, camp, short, full] of cases) {
      const html = renderToStaticMarkup(<WithTopic>{rowCampChip(myRow({ pover }), 'my')}</WithTopic>);
      expect(html).toContain(`oped-camptag-${camp}`);
      expect(html).toContain(`<span>${short}</span>`); // t/1451: the short code is in the accessible name, not aria-hidden
      expect(html).not.toContain(`aria-hidden="true">${short}<`);
      expect(html).toContain(`title="${full}"`);
      expect(html).toContain(`>${full}</span>`);
    }
  });

  it('renders a tag for a Community row once pover is present (t/4721)', () => {
    const html = renderToStaticMarkup(<WithTopic>{rowCampChip(communityRow({ pover: 'skeptic' }), 'community')}</WithTopic>);
    expect(html).toContain('oped-camptag-skp');
    expect(html).toContain('Skeptic');
  });

  it('renders no tag for a missing pover on Community (pre-t/4721 rows)', () => {
    expect(renderToStaticMarkup(<WithTopic>{rowCampChip(communityRow(), 'community')}</WithTopic>)).toBe('');
  });

  it('renders no tag for an unresolvable pover value rather than an empty tag', () => {
    expect(renderToStaticMarkup(<WithTopic>{rowCampChip(myRow({ pover: 'not-a-real-pover' as ChatSessionSummary['pover'] }), 'my')}</WithTopic>)).toBe('');
  });

  it('keeps the CAMP header on a narrow column', () => {
    const col = buildChatLibraryListConfig({} as unknown as ChatLibraryListDeps).columns.find((c) => c.key === 'camp')!;
    expect(col.header).toBe('Camp');
    expect(col.width).toBe('90px');
  });
});

// Quality (#8465 on t/3098): under a non-AI topic a row's `pover` can be a camp key of the topic on
// screen (NewChatDialog defaults `pover` to firstCampTab). The chip's renderers know only the AI camps,
// so such a row must draw no chip — an empty chip would throw when pressed. The guard stays AI-only
// until OpEdCampTags and PerspectiveCard are topic-aware (t/2757).
describe('rowCampChip under a non-AI topic (Quality, #8465)', () => {
  const baseCamp = BUILTIN_AI_MANIFEST.camps[0];
  const TwoCampTopic = createTopicContext({
    ...structuredClone(BUILTIN_AI_MANIFEST),
    camps: [
      { ...baseCamp, key: 'alpha', prefix: 'alp', label: 'Alpha' },
      { ...baseCamp, key: 'beta', prefix: 'bet', label: 'Beta' },
    ],
  }, { packRoot: '<fixture>' });
  const WithTwoCamps = topicWrapper(TwoCampTopic);

  it('renders no chip when the row pover is a camp of the topic on screen', () => {
    expect(renderToStaticMarkup(<WithTwoCamps>{rowCampChip(myRow({ pover: 'alpha' as ChatSessionSummary['pover'] }), 'my')}</WithTwoCamps>)).toBe('');
  });

  it('still renders the chip for an AI pover — the guard is AI-only until the renderers are topic-aware', () => {
    const html = renderToStaticMarkup(<WithTwoCamps>{rowCampChip(myRow({ pover: 'accelerationist' }), 'my')}</WithTwoCamps>);
    expect(html).toContain('oped-camptag-acc');
  });
});

// t/3464: off the built-in AI topic the row draws the open topic's own camp tag (OpEdCampTags
// TopicTag, #8837) — bare tags, no PerspectiveChip wrapper — and nothing for a pover that is not
// a camp of the topic on screen. The fixture is a real page topic (id differs from the built-in
// one, so isBuiltinTopic is false), unlike the Quality fixture above which keeps the AI id.
describe('rowCampChip under a pack topic (t/3464)', () => {
  const { compat: _aiCompat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as ReturnType<typeof toPublicTopic> & { compat?: unknown };
  const PackTopic = createPageTopicContext('energy-policy', {
    ...form,
    camps: form.camps.slice(0, 2).map((c, i) => ({
      ...c,
      key: i === 0 ? 'utilities' : 'regulators',
      prefix: i === 0 ? 'utl' : 'reg',
      label: i === 0 ? 'Utilities' : 'Regulators',
    })),
  });
  const WithPack = topicWrapper(PackTopic);

  it('renders the open topic camp tag by key and by prefix, with no chip wrapper', () => {
    for (const pover of ['utilities', 'utl']) {
      const html = renderToStaticMarkup(<WithPack>{rowCampChip(myRow({ pover: pover as ChatSessionSummary['pover'] }), 'my')}</WithPack>);
      expect(html).toContain('oped-camptag');
      expect(html).toContain('data-camp="utl"');
      expect(html).toContain('Utilities');
      expect(html).not.toContain('perspective-chip');
      expect(html).not.toContain('aria-haspopup');
    }
  });

  it('renders nothing for a pover that is not a camp of the open topic', () => {
    expect(renderToStaticMarkup(<WithPack>{rowCampChip(myRow({ pover: 'accelerationist' as ChatSessionSummary['pover'] }), 'my')}</WithPack>)).toBe('');
  });

  it('renders nothing for a missing pover under a pack topic', () => {
    expect(renderToStaticMarkup(<WithPack>{rowCampChip(myRow({ pover: undefined }), 'my')}</WithPack>)).toBe('');
  });
});

// t/1184: the Model column is Advanced-only. Runs the real config through the shared visibility rule.
describe('Chat list Model column (t/1184)', () => {
  const config = buildChatLibraryListConfig({} as unknown as ChatLibraryListDeps);
  const rows = [myRow({ id: 'a', chat_model: 'gemini-x' }), myRow({ id: 'b', chat_model: 'claude-y' })];
  const keys = (mode: 'simple' | 'advanced') =>
    visibleLibraryColumns(config.columns, rows, 'my', mode).map((c) => c.key);

  it('hides Model in Simple view and keeps the other columns', () => {
    expect(keys('simple')).toEqual(['camp', 'mode', 'updated']);
  });

  it('shows Model in Advanced view', () => {
    expect(keys('advanced')).toEqual(['camp', 'mode', 'model', 'updated']);
  });
});

// t/1399: the camp tag is a PerspectiveChip: it opens the About card and does not open the chat row.
describe('rowCampChip as a PerspectiveChip (t/1399)', () => {
  it('is a button named for the camp plus the hidden suffix, with the tag inside', () => {
    render(<WithTopic><div>{rowCampChip(myRow({ pover: 'safetyist' }), 'my')}</div></WithTopic>);
    const b = screen.getByRole('button', { name: 'Saf Safetyist about this perspective' });
    expect(b).toHaveAttribute('aria-haspopup', 'dialog');
    expect(b.querySelector('.oped-camptag-saf')).not.toBeNull();
  });

  it('pressing it opens the card and does not trigger the row\'s own click', () => {
    const rowClick = vi.fn();
    render(<WithTopic><div onClick={rowClick}>{rowCampChip(myRow({ pover: 'skeptic' }), 'my')}</div></WithTopic>);
    fireEvent.click(screen.getByRole('button', { name: /^Skp Skeptic/ }));
    expect(screen.getByRole('dialog', { name: 'About this perspective' })).toBeInTheDocument();
    expect(rowClick).not.toHaveBeenCalled();
  });
});

describe('default order (t/1741)', () => {
  it('lists chats newest first by their last activity until a column sort is set', () => {
    const config = buildChatLibraryListConfig({} as unknown as ChatLibraryListDeps);
    expect(config.defaultSortKey?.('my')).toBe('updated');
    expect(config.defaultSortKey?.('community')).toBe('updated');
    expect(config.columns.find((c) => c.key === 'updated')?.compare).toBeTypeOf('function');
  });
});

describe('the Chats row action submits to the community (t/1745)', () => {
  it('opts into Submit to Community and names the thing a chat, and passes onShare through untouched', () => {
    const onShare = vi.fn();
    const config = buildChatLibraryListConfig({ onShare } as unknown as ChatLibraryListDeps);
    expect(config.submitToCommunity).toBe(true);
    expect(config.submitNoun).toBe('chat');
    expect(config.onShare).toBe(onShare);
  });
});

describe('no contributor second line (t/2521, PI via t/2520)', () => {
  it('returns no second line for a Community row that has a contributor, and none for My', () => {
    const config = buildChatLibraryListConfig({} as unknown as ChatLibraryListDeps);
    const withContributor = communityRow({ community_metadata: { submitted_by_display: 'Contributor-017abd68' } } as Partial<CommunityChat>);
    expect(config.secondaryLine(withContributor, 'community')).toBeNull();
    expect(config.secondaryLine(myRow(), 'my')).toBeNull();
  });
});

// t/2534: the row shows the short title; the full topic is the tooltip; no short title yet = today's text.
describe('Chat list short title (t/2534)', () => {
  const config = buildChatLibraryListConfig({} as unknown as ChatLibraryListDeps);
  const full = 'What requirements should communities place on datacenters before approving them?';

  it('shows short_title, with the full topic as the tooltip, on My and Community rows', () => {
    const my = myRow({ title: full, short_title: 'Datacenter requirements', title_provenance: 'ai-drafted' });
    const com = communityRow({ title: full, short_title: 'Datacenter requirements', title_provenance: 'fallback' });
    expect(config.getTitle(my, 'my')).toBe('Datacenter requirements');
    expect(config.getTitle(com, 'community')).toBe('Datacenter requirements');
    expect(config.getTitleTooltip!(my, 'my')).toBe(full);
    expect(config.getTitleTooltip!(com, 'community')).toBe(full);
  });

  it('shows the original title when there is no short_title (pending, failed or an old record)', () => {
    expect(config.getTitle(myRow({ title: full }), 'my')).toBe(full);
    expect(config.getTitle(myRow({ title: full, short_title: '' }), 'my')).toBe(full);
    expect(config.getTitleTooltip!(myRow({ title: full }), 'my')).toBe(full);
  });

  it('search matches both the short title and the full topic', () => {
    const rows = [myRow({ id: 'a', title: full, short_title: 'Datacenter requirements' }), myRow({ id: 'b', title: 'Other' })];
    expect(config.filter(rows, 'datacenter', 'my').map((r) => r.id)).toEqual(['a']);
    expect(config.filter(rows, 'approving', 'my').map((r) => r.id)).toEqual(['a']);
  });

  it('opts into the one-line title clamp, so a short title arriving does not change the row height (t/2492#2)', () => {
    expect(config.titleOneLine).toBe(true);
  });
});
