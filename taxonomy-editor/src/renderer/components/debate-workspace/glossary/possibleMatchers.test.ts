// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3719: the word filter in front of the surface regexes must never lose a mark.

import { describe, it, expect } from 'vitest';
import { scanAliases, makeAliasMatcher, type AliasMatcher } from '@lib/entities/aliasScan';
import { possibleMatchers } from './entityMarks';

const matcher = (ref: string, surface: string, mode: 'insensitive' | 'exact_case' = 'insensitive') => makeAliasMatcher(ref, surface, mode) as AliasMatcher;
const matchers = [matcher('a', 'Open Weights Alliance'), matcher('n', 'NIST', 'exact_case'), matcher('m', 'Meta'), matcher('z', 'Zürich Lab'), matcher('x', 'Absent Body')];

describe('possibleMatchers', () => {
  it.each([
    'The OPEN weights\n  alliance wrote to NIST and meta.',
    'Nist is not the short name, and the alliance for open weights is another thing.',
    'ZÜRICH LAB; metadata; (Meta).',
    'Nothing named here.',
  ])('finds what the whole set finds in %j', text => {
    expect(scanAliases(text, possibleMatchers(text, matchers))).toEqual(scanAliases(text, matchers));
  });

  it('leaves out a surface whose words are not all there', () => {
    expect(possibleMatchers('Open the body.', matchers).map(m => m.ref)).toEqual([]);
    expect(possibleMatchers('NIST and Meta', matchers).map(m => m.ref)).toEqual(['n', 'm']);
  });
});
