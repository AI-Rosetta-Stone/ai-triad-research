// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4718: camp chip beside each chat's title, My and Community. Tests `rowCampChip` directly
// (mirrors debateLibraryConfig.test.ts's pattern for renderDebateStatus) rather than through a
// full LibraryListPage render, since the chip is the only new logic here — getTitle/filter are
// untouched by this ticket.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { rowCampChip, buildChatLibraryListConfig, type ChatLibraryListDeps } from './chatLibraryListConfig';
import { visibleLibraryColumns } from '../shared/libraryColumnVisibility';
import type { ChatSessionSummary } from '../../types/chat';
import type { CommunityChat } from '../../hooks/useCommunityStore';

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
      const html = renderToStaticMarkup(rowCampChip(myRow({ pover }), 'my'));
      expect(html).toContain(`oped-camptag-${camp}`);
      expect(html).toContain(`<span>${short}</span>`); // t/1451: the short code is in the accessible name, not aria-hidden
      expect(html).not.toContain(`aria-hidden="true">${short}<`);
      expect(html).toContain(`title="${full}"`);
      expect(html).toContain(`>${full}</span>`);
    }
  });

  it('renders a tag for a Community row once pover is present (t/4721)', () => {
    const html = renderToStaticMarkup(rowCampChip(communityRow({ pover: 'skeptic' }), 'community'));
    expect(html).toContain('oped-camptag-skp');
    expect(html).toContain('Skeptic');
  });

  it('renders no tag for a missing pover on Community (pre-t/4721 rows)', () => {
    expect(rowCampChip(communityRow(), 'community')).toBeNull();
  });

  it('renders no tag for an unresolvable pover value rather than an empty tag', () => {
    expect(rowCampChip(myRow({ pover: 'not-a-real-pover' as ChatSessionSummary['pover'] }), 'my')).toBeNull();
  });

  it('keeps the CAMP header on a narrow column', () => {
    const col = buildChatLibraryListConfig({} as unknown as ChatLibraryListDeps).columns.find((c) => c.key === 'camp')!;
    expect(col.header).toBe('Camp');
    expect(col.width).toBe('90px');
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
    render(<div>{rowCampChip(myRow({ pover: 'safetyist' }), 'my')}</div>);
    const b = screen.getByRole('button', { name: 'Saf Safetyist about this perspective' });
    expect(b).toHaveAttribute('aria-haspopup', 'dialog');
    expect(b.querySelector('.oped-camptag-saf')).not.toBeNull();
  });

  it('pressing it opens the card and does not trigger the row\'s own click', () => {
    const rowClick = vi.fn();
    render(<div onClick={rowClick}>{rowCampChip(myRow({ pover: 'skeptic' }), 'my')}</div>);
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
