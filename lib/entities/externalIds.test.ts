// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { curatedWikidataEntities, isWikidataQid, wikidataQid, wikidataUrl } from './externalIds.js';

describe('curated Wikidata ids (t/1411)', () => {
  it('every entry is a well-formed QID for an ent-* id, and no QID is used by two entities', () => {
    const ids = curatedWikidataEntities();
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) {
      expect(id).toMatch(/^ent-\d{3}$/);
      expect(isWikidataQid(wikidataQid(id) as string), id).toBe(true);
    }
    const qids = ids.map((i) => wikidataQid(i));
    expect(new Set(qids).size).toBe(qids.length);
  });

  it('looks up a known entity and returns undefined for an uncurated one', () => {
    expect(wikidataQid('ent-132')).toBe('Q115564437'); // ChatGPT
    expect(wikidataQid('ent-123')).toBeUndefined(); // DeepSeek: ambiguous between company, chatbot and models, left out on purpose
    expect(wikidataQid('nope')).toBeUndefined();
  });

  it('validates QID shape and builds the URL', () => {
    for (const bad of ['', 'q1', 'Q0', 'Q', 'Q12a', ' Q1']) expect(isWikidataQid(bad), bad).toBe(false);
    expect(isWikidataQid('Q42')).toBe(true);
    expect(wikidataUrl('Q42')).toBe('https://www.wikidata.org/wiki/Q42');
  });
});
