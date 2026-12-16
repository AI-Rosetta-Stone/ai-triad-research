// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2364 (DevOps Lead p/256#54): the measurement picked an all-capitals crude-insult image twice. Results like that never rank.
import { describe, it, expect } from 'vitest';
import { rankCandidates, parseOpenverseResponse } from './leadImagePick.js';

const result = (title: string, tags: string[] = []) => parseOpenverseResponse(JSON.stringify({ results: [{
  id: 'x', title, creator: 'A', url: 'https://img.example.org/a.jpg', foreign_landing_url: 'https://example.org/p', license: 'by', license_version: '2.0',
  tags: tags.map(name => ({ name })), width: 1600, height: 900, mature: false,
}] }));
const TERMS = ['recording', 'studio'];

describe('rankCandidates screens crude, sexual and shouting images', () => {
  it('keeps an ordinary matching image', () => { expect(rankCandidates(TERMS, result('Recording studio desk'))).toHaveLength(1); });
  it('drops a title in capitals even when it matches', () => { expect(rankCandidates(TERMS, result('RECORDING STUDIO'))).toHaveLength(0); });
  it('drops a title with a crude word, and a tag with one', () => {
    expect(rankCandidates(TERMS, result('Recording studio sucks'))).toHaveLength(0);
    expect(rankCandidates(TERMS, result('Recording studio', ['nsfw']))).toHaveLength(0);
  });
  it('matches whole words only: a longer word that contains one is fine', () => { expect(rankCandidates(TERMS, result('Recording studio classes', ['grass']))).toHaveLength(1); });
});

describe('rankCandidates: a matched term must be in the image title', () => {
  it('a tag-only match is not ranked and is counted as irrelevant', () => {
    const rejects = { screened: 0, irrelevant: 0 };
    expect(rankCandidates(['digital', 'protection'], result('A Bitcoin You Can Flip', ['digital', 'protection']), rejects)).toHaveLength(0);
    expect(rejects).toEqual({ screened: 0, irrelevant: 1 });
    expect(rankCandidates(['digital', 'protection'], result('Digital privacy', ['protection']))).toHaveLength(1);
  });
  it('counts screened results apart from irrelevant ones', () => {
    const rejects = { screened: 0, irrelevant: 0 };
    rankCandidates(TERMS, result('RECORDING STUDIO'), rejects);
    expect(rejects).toEqual({ screened: 1, irrelevant: 0 });
  });
});
