// @vitest-environment node

// t/2397 (t/2288): the contract that every SERVER-OWNED debate field is classified for the public community read, and that the classification holds
// end to end: stored item -> loadCommunityItem -> withPublicLeadImage (what GET /api/community/debates/:id sends). On 12-16 `lead_image` and `round_titles`
// were written to published debates but dropped by the read, two allowlist bugs found only in prod canaries. A field added to SERVER_OWNED_DEBATE_FIELDS
// now fails this file until someone says whether the public sees it, and the item JSON is checked for a private marker in every field.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(normalize(p)) ?? null),
    writeFile: vi.fn(async (p: string, content: string) => { files.set(normalize(p), content); }),
    listDirectory: vi.fn(async () => []),
  }),
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { loadCommunityItem } from '../community/community.js';
import { withPublicLeadImage } from '../routes/leadImage.js';
import { SERVER_OWNED_DEBATE_FIELDS } from '../../../../lib/debate/serverOwnedFields.js';
import { aiTopic } from './communityTopics.js';

/** Every server-owned field and whether a public reader sees (a projection of) it. Adding a field to SERVER_OWNED_DEBATE_FIELDS fails the first test until it is listed here. */
const PUBLIC_VISIBILITY: Record<(typeof SERVER_OWNED_DEBATE_FIELDS)[number], 'public' | 'never-public'> = {
  lead_image: 'public',
  lead_image_attempt: 'never-public',
  round_titles: 'public',
  round_titles_attempt: 'never-public',
};

const ID = '9';
const SHA = 'a'.repeat(64);
const lead = {
  source: 'openverse', openverse_id: 'abc-123', title: 'Policy workshop', creator: 'A. Photographer', creator_url: 'https://example.org/u/ap',
  license: 'by-sa', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/', landing_url: 'https://example.org/photo/1',
  query: 'ai governance', matched_terms: ['governance'], alt: 'People at a workshop', content_type: 'image/jpeg', bytes: 1234, width: 1600, height: 900,
  sha256: SHA, blob_key: `debate-${ID}.lead.jpg`, stored_at: '2026-12-16T01:00:00.000Z',
};
const STORED: Record<string, unknown> = {
  lead_image: lead,
  lead_image_attempt: { at: 't', outcome: 'PRIVATE_LEAD_ATTEMPT' },
  round_titles: { model: 'PRIVATE_ROUND_MODEL', generated_at: 'PRIVATE_AT', items: [{ entry_id: 's1', round: 1, title: 'Early lever' }] },
  round_titles_attempt: { at: 't', outcome: 'PRIVATE_ROUND_ATTEMPT' },
};

beforeEach(() => {
  files.clear();
  files.set(`/data/community/debates/debate-${ID}.json`, JSON.stringify({
    id: ID, title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [], topic: { original: 'Q', final: 'Q' },
    ...STORED, community_metadata: { submitted_by_display: 'Contributor-abcd1234', approved_at: 'x', original_id: 'private-uuid' },
  }));
});

describe('server-owned debate fields on the public community read (t/2397)', () => {
  it('every server-owned field is classified, and no stale entry remains', () => {
    expect(Object.keys(PUBLIC_VISIBILITY).sort()).toEqual([...SERVER_OWNED_DEBATE_FIELDS].sort());
  });

  it('the item the route sends carries each public field, and no never-public field or private marker', async () => {
    const item = withPublicLeadImage(await loadCommunityItem('debates', ID, aiTopic), ID) as Record<string, unknown>;
    for (const f of SERVER_OWNED_DEBATE_FIELDS) {
      if (PUBLIC_VISIBILITY[f] === 'public') expect(item[f], `${f} must reach the public read`).toBeDefined();
      else expect(item, `${f} must never reach the public read`).not.toHaveProperty(f);
    }
    expect(JSON.stringify(item)).not.toMatch(/PRIVATE_|blob_key|private-uuid/);
  });

  it('the public values are the projected shapes: lead_image without blob_key, round_titles as items only', async () => {
    const item = withPublicLeadImage(await loadCommunityItem('debates', ID, aiTopic), ID) as Record<string, unknown>;
    const { blob_key: _k, ...publicLead } = lead;
    expect(item.lead_image).toEqual(publicLead);
    expect(item.round_titles).toEqual({ items: [{ entry_id: 's1', round: 1, title: 'Early lever' }] });
  });
});
