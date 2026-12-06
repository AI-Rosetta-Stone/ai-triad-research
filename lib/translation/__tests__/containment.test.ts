// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { containsPhrase, matchingPhrases, resolveByContainment, stem, words } from '../containment.js';

// Fixtures here are written from the matching rule (dictionary/README: a characteristic phrase "signals this sense in
// context"), not drawn from validation_set.json (TL t/1408).

describe('words and stem', () => {
  it('lowercases and splits on anything that is not a letter or digit', () => {
    expect(words('Mesa-Optimizer, RLHF; "reward hacking"!')).toEqual(['mesa', 'optimizer', 'rlhf', 'reward', 'hacking']);
    expect(words('')).toEqual([]);
  });

  it('folds a plural, -ing and -ed form onto the base, and leaves short words and double-s alone', () => {
    expect(stem('systems')).toBe('system');
    expect(stem('policies')).toBe('policy');
    expect(stem('boxes')).toBe('box');
    expect(stem('testing')).toBe('test');
    expect(stem('tested')).toBe('test');
    expect(stem('class')).toBe('class');
    expect(stem('gas')).toBe('gas');
    expect(stem('is')).toBe('is');
  });
});

describe('containsPhrase', () => {
  it('matches a phrase contiguous in the context, case-insensitively, at word boundaries', () => {
    expect(containsPhrase('reward hacking', 'We saw Reward Hacking in the agent.')).toBe(true);
    expect(containsPhrase('reward hacking', 'reward and then hacking')).toBe(false); // not contiguous
    expect(containsPhrase('hack', 'the hacker tried')).toBe(false); // not a word boundary
    expect(containsPhrase('ai', 'said that')).toBe(false); // 'ai' inside no word
  });

  it('allows a plural or -ing variant on either side', () => {
    expect(containsPhrase('safety benchmark', 'new safety benchmarks appeared')).toBe(true);
    expect(containsPhrase('safety benchmarks', 'a safety benchmark')).toBe(true);
    expect(containsPhrase('stress test', 'while stress testing models')).toBe(true);
  });

  it('is order sensitive and needs the whole phrase', () => {
    expect(containsPhrase('red team', 'team red')).toBe(false);
    expect(containsPhrase('red team exercise', 'a red team found it')).toBe(false);
  });

  it('never matches an empty phrase', () => {
    expect(containsPhrase('', 'anything')).toBe(false);
    expect(containsPhrase('...', 'anything')).toBe(false);
  });

  it('matchingPhrases keeps dictionary order', () => {
    expect(matchingPhrases(['b c', 'x', 'a b'], 'a b c')).toEqual(['b c', 'a b']);
  });
});

describe('resolveByContainment: exactly one sense with a matching phrase', () => {
  const senses = [
    { canonical_form: 'sense_a', characteristic_phrases: ['model weights', 'open release'] },
    { canonical_form: 'sense_b', characteristic_phrases: ['compute threshold', 'training run'] },
  ];

  it('settles when one sense matches', () => {
    expect(resolveByContainment(senses, 'a large training run last year').sense).toBe('sense_b');
  });

  it('settles on one sense even when it has several matches', () => {
    const v = resolveByContainment(senses, 'the model weights and the open release');
    expect(v.sense).toBe('sense_a');
    expect(v.matches.sense_a).toEqual(['model weights', 'open release']);
  });

  it('does not settle when two senses match, or none does', () => {
    expect(resolveByContainment(senses, 'model weights in a training run').sense).toBeNull();
    expect(resolveByContainment(senses, 'nothing relevant here').sense).toBeNull();
  });

  it('lists every candidate in the matches, matching or not', () => {
    expect(Object.keys(resolveByContainment(senses, 'nothing').matches)).toEqual(['sense_a', 'sense_b']);
  });
});
