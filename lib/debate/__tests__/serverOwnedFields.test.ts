// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2243 (TL review of #7492, finding 1) and t/2252: the one list and the one carry-over rule for the SERVER-OWNED debate fields, and the delta merge that
// enforces them on its RESULT, so a PATCH cannot set them by `changedFields` or by `meta`.
import { describe, expect, it } from 'vitest';
import { DELTA_META_KEYS, SERVER_OWNED_DEBATE_FIELDS, dropServerOwnedFromDelta, keepStoredServerOwnedFields, withoutServerOwnedFields } from '../serverOwnedFields.js';
import { applyDebateDelta } from '../applyDebateDelta.js';
import type { DebateDelta, DebateSession } from '../types.js';

const STORED = {
  lead_image: { blob_key: 'debate-d1.lead.jpg', title: 'stored' },
  lead_image_attempt: { at: 't', outcome: 'stored' },
  round_titles: { model: 'm', generated_at: 't', items: [{ entry_id: 'e1', round: 1, title: 'Stored title' }] },
  round_titles_attempt: { at: 't', outcome: 'stored' },
};
const FORGED = {
  lead_image: { blob_key: 'debate-other.lead.jpg', title: 'forged' }, lead_image_attempt: { outcome: 'no-match' },
  round_titles: { items: [{ entry_id: 'e1', round: 1, title: 'Forged' }] }, round_titles_attempt: { outcome: 'failed' },
};

describe('the list', () => {
  it('names the lead image and the round titles fields, and only the three allowed meta keys', () => {
    expect([...SERVER_OWNED_DEBATE_FIELDS]).toEqual(['lead_image', 'lead_image_attempt', 'round_titles', 'round_titles_attempt']);
    expect([...DELTA_META_KEYS]).toEqual(['title', 'updated_at', 'phase']);
  });
});

describe('keepStoredServerOwnedFields', () => {
  it('drops what the client sent and writes the STORED values back, for every field', () => {
    const out = keepStoredServerOwnedFields({ id: 'd1', title: 'new', ...FORGED }, { id: 'd1', ...STORED });
    expect(out).toEqual({ id: 'd1', title: 'new', ...STORED });
  });
  it('a stored debate without a field leaves it absent, whatever the client sent; a new debate (no stored) keeps none', () => {
    const partial = keepStoredServerOwnedFields({ id: 'd1', ...FORGED }, { id: 'd1', lead_image: STORED.lead_image });
    expect(Object.keys(partial).sort()).toEqual(['id', 'lead_image']);
    for (const stored of [null, undefined]) expect(Object.keys(keepStoredServerOwnedFields({ id: 'd1', ...FORGED }, stored))).toEqual(['id']);
  });
  it('does not change its arguments, and passes a non-object through', () => {
    const body = { id: 'd1', ...FORGED }; const stored = { id: 'd1', ...STORED };
    keepStoredServerOwnedFields(body, stored);
    expect(body).toEqual({ id: 'd1', ...FORGED });
    expect(stored).toEqual({ id: 'd1', ...STORED });
    expect(keepStoredServerOwnedFields('x', stored)).toBe('x');
    expect(keepStoredServerOwnedFields(null, stored)).toBeNull();
  });
});

describe('dropServerOwnedFromDelta / withoutServerOwnedFields', () => {
  it('removes the four fields from changedFields and every key outside the three from meta, in place', () => {
    const delta = { changedFields: { title: 'kept', ...FORGED }, meta: { title: 't', updated_at: 'u', phase: 'debate', ...FORGED, other: 1 } };
    expect(dropServerOwnedFromDelta(delta)).toBe(delta);
    expect(delta.changedFields).toEqual({ title: 'kept' });
    expect(delta.meta).toEqual({ title: 't', updated_at: 'u', phase: 'debate' });
  });
  it('the copying form leaves the original alone', () => {
    const delta = { changedFields: { ...FORGED }, meta: { ...FORGED } };
    const clean = withoutServerOwnedFields(delta);
    expect(clean.changedFields).toEqual({});
    expect(clean.meta).toEqual({});
    expect(Object.keys(delta.changedFields)).toHaveLength(4);
    expect(Object.keys(delta.meta)).toHaveLength(4);
  });
  it('a delta with no changedFields or meta, or not an object, is returned as it is', () => {
    const bare = { baseVersion: 1 };
    expect(dropServerOwnedFromDelta(bare)).toEqual({ baseVersion: 1 });
    expect(dropServerOwnedFromDelta(null as unknown as { changedFields?: unknown })).toBeNull();
  });
});

function session(over: Partial<DebateSession> = {}): DebateSession {
  return {
    id: 'd1', title: 'T', created_at: 'c', updated_at: 'u', phase: 'debate', topic: { original: 'o', refined: 'r', final: 'f' }, source_type: 'topic', source_ref: '',
    source_content: '', active_povers: [], user_is_pover: false, transcript: [], context_summaries: [], _saveVersion: 3, ...STORED, ...over,
  } as unknown as DebateSession;
}
function delta(over: Partial<DebateDelta> = {}): DebateDelta {
  return { debateId: 'd1', baseVersion: 3, changedFields: {}, newTranscriptEntries: [], changedNodes: [], changedEdges: [], newMutations: [], ...over } as DebateDelta;
}

describe('applyDebateDelta enforces the rule on the merged result', () => {
  it('a delta that sets the fields by changedFields leaves the stored values', () => {
    const merged = applyDebateDelta(session(), delta({ changedFields: { title: 'renamed', ...FORGED } as never }));
    expect(merged.title).toBe('renamed');
    for (const f of SERVER_OWNED_DEBATE_FIELDS) expect(merged[f]).toEqual(STORED[f]);
  });
  it('a delta that sets them through meta leaves the stored values, and the allowed meta keys still merge', () => {
    const merged = applyDebateDelta(session(), delta({ meta: { title: 'by meta', updated_at: 'new', phase: 'synthesis', ...FORGED } as never }));
    expect([merged.title, merged.updated_at, merged.phase]).toEqual(['by meta', 'new', 'synthesis']);
    for (const f of SERVER_OWNED_DEBATE_FIELDS) expect(merged[f]).toEqual(STORED[f]);
  });
  it('a delta cannot remove them either, and a stored debate without them gets none from the delta', () => {
    const bare = session({ lead_image: undefined, lead_image_attempt: undefined, round_titles: undefined, round_titles_attempt: undefined });
    const merged = applyDebateDelta(bare, delta({ changedFields: { ...FORGED } as never, meta: { ...FORGED } as never }));
    for (const f of SERVER_OWNED_DEBATE_FIELDS) expect(f in merged).toBe(false);
    const kept = applyDebateDelta(session(), delta({ changedFields: { lead_image: undefined } as never }));
    expect(kept.lead_image).toEqual(STORED.lead_image);
  });
  it('does not change the delta it was given, and still increments the version', () => {
    const d = delta({ changedFields: { ...FORGED } as never, meta: { ...FORGED } as never });
    const merged = applyDebateDelta(session(), d);
    expect(Object.keys(d.changedFields)).toHaveLength(4);
    expect(Object.keys(d.meta ?? {})).toHaveLength(4);
    expect(merged._saveVersion).toBe(4);
  });
});
