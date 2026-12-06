// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4718: camp chip beside each chat's title, My and Community. Tests `rowCampChip` directly
// (mirrors debateLibraryConfig.test.ts's pattern for renderDebateStatus) rather than through a
// full LibraryListPage render, since the chip is the only new logic here — getTitle/filter are
// untouched by this ticket.

import { describe, it, expect } from 'vitest';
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
      expect(html).toContain(`aria-hidden="true">${short}<`);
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
