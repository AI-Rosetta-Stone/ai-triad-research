// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { debateIdFromQuery, matchesDebateId, MIN_ID_PREFIX } from './debateIdMatch';
import { filterDebateRows, type DebateRow } from './debateLibraryConfig';
import { filterCommunityDebates } from './communityFilter';
import type { CommunityDebate } from '../../hooks/useCommunityStore';

const ID = '988763ae-96a7-44e9-a1a9-ff59cab5cd96';
const OTHER = 'bb3d1665-5ab0-4ab3-b018-9d016475ad25';

describe('debateIdFromQuery (t/2053)', () => {
  it('takes a full id', () => expect(debateIdFromQuery(ID)).toBe(ID));
  it('takes an id prefix of exactly 8 characters', () => expect(debateIdFromQuery('988763ae')).toBe('988763ae'));
  it('does not take 7 characters: that is ordinary search text', () => {
    expect(MIN_ID_PREFIX).toBe(8);
    expect(debateIdFromQuery('988763a')).toBeNull();
  });
  it('lowercases and trims', () => expect(debateIdFromQuery(`  ${ID.toUpperCase()}\n`)).toBe(ID));
  it('takes the id out of a debate URL with a query string', () => {
    expect(debateIdFromQuery(`https://aitriad.example/debate/${ID}?community=1&view=report`)).toBe(ID);
  });
  it('takes the id out of a path-only URL and a URL with a fragment', () => {
    expect(debateIdFromQuery(`/debate/${ID}`)).toBe(ID);
    expect(debateIdFromQuery(`https://x.test/debate/${ID}#top`)).toBe(ID);
    expect(debateIdFromQuery(`https://x.test/debate/${ID}/`)).toBe(ID);
  });
  it('takes a URL with a short id segment only when it is 8+ characters', () => {
    expect(debateIdFromQuery('https://x.test/debate/988763ae?view=brief')).toBe('988763ae');
    expect(debateIdFromQuery('https://x.test/debate/988763a?view=brief')).toBeNull();
  });
  it('is null for ordinary words, short strings, empty text and non-id URLs', () => {
    for (const q of ['', '   ', 'regulation', 'accelerationist', 'ai safety', 'facebook', 'decade', 'https://x.test/chat/988763ae-96a7', 'https://x.test/debate/', 'zzzzzzzz-zzzz']) {
      expect(debateIdFromQuery(q)).toBeNull();
    }
  });
  it('is null for something longer than an id', () => expect(debateIdFromQuery(`${ID}0`)).toBeNull());
});

describe('matchesDebateId (t/2053)', () => {
  it('matches the full id, an 8+ prefix and a URL; not another debate', () => {
    expect(matchesDebateId([ID], ID)).toBe(true);
    expect(matchesDebateId([ID], '988763ae-96a7')).toBe(true);
    expect(matchesDebateId([ID], `https://x.test/debate/${ID}?community=1`)).toBe(true);
    expect(matchesDebateId([OTHER], ID)).toBe(false);
    expect(matchesDebateId([ID], '988763af')).toBe(false);
  });
  it('matches a prefix only at the start of the id, not in the middle', () => {
    expect(matchesDebateId([ID], '96a744e9')).toBe(false);
    expect(matchesDebateId([ID], '96a7-44e9')).toBe(false);
  });
  it('is case-insensitive on both sides', () => expect(matchesDebateId([ID.toUpperCase()], ID.slice(0, 8))).toBe(true));
  it('does not match 7 characters, even of a real id', () => expect(matchesDebateId([ID], ID.slice(0, 7))).toBe(false));
  it('checks every id given and ignores missing ones', () => {
    expect(matchesDebateId([undefined, null, OTHER, ID], ID)).toBe(true);
    expect(matchesDebateId([undefined, null], ID)).toBe(false);
  });
});

function myRow(id: string, title: string, topic?: string): DebateRow {
  return { id, title, topic_text: topic, created_at: '', updated_at: '', phase: 'closed' } as unknown as DebateRow;
}
function communityRow(id: string, title: string, originalId?: string): CommunityDebate {
  return {
    id, title, created_at: '', updated_at: '',
    community_metadata: originalId ? { submitted_by_display: 'a', submitted_at: '', approved_at: '', original_id: originalId } : undefined,
  } as unknown as CommunityDebate;
}

describe('library filters find a debate by its id (t/2053)', () => {
  const my = [myRow(ID, 'Open-weight models'), myRow(OTHER, 'Chip export controls')];
  it('My: full id, prefix, URL each return that debate only', () => {
    for (const q of [ID, ID.slice(0, 8), `http://localhost/debate/${ID}`]) {
      expect(filterDebateRows(my, q, 'my').map(r => r.id)).toEqual([ID]);
    }
  });
  it('My: ordinary text still matches the title; a 7-character id prefix matches nothing', () => {
    expect(filterDebateRows(my, 'chip', 'my').map(r => r.id)).toEqual([OTHER]);
    expect(filterDebateRows(my, ID.slice(0, 7), 'my')).toEqual([]);
  });
  const community = [communityRow('c-1', 'Pause or not', ID), communityRow(OTHER, 'Evals'), communityRow('c-3', 'Other')];
  it('Community: the row id, and the original id it was submitted from, are both found', () => {
    expect(filterCommunityDebates(community, OTHER).map(r => r.id)).toEqual([OTHER]);
    expect(filterCommunityDebates(community, ID).map(r => r.id)).toEqual(['c-1']);
    expect(filterCommunityDebates(community, `https://x.test/debate/${OTHER}?community=1`).map(r => r.id)).toEqual([OTHER]);
    expect(filterDebateRows(community as unknown as DebateRow[], OTHER.slice(0, 8), 'community').map(r => r.id)).toEqual([OTHER]);
  });
  it('Community: title text still works and an empty query returns the list', () => {
    expect(filterCommunityDebates(community, 'pause').map(r => r.id)).toEqual(['c-1']);
    expect(filterCommunityDebates(community, '  ')).toHaveLength(3);
  });
});
