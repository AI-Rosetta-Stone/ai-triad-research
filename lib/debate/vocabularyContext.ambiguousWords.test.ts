// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import type { ColloquialTerm, StandardizedTerm } from '../dictionary/types.js';
import { formatAmbiguousWordsRule } from './vocabularyContext.js';

const std = (...forms: string[]) => forms.map(display_form => ({ display_form }) as StandardizedTerm);
const word = (colloquial_term: string, status = 'do_not_use_bare') => ({ colloquial_term, status }) as ColloquialTerm;

describe('formatAmbiguousWordsRule (t/3644)', () => {
  it('lists a word with the qualifiers of its display forms', () => {
    const rule = formatAmbiguousWordsRule(std('risk (existential)', 'risk (systemic/structural)', 'alignment (safety)'), [word('risk')]);
    expect(rule).toContain('  risk: existential | structural | systemic\n');
    expect(rule).not.toContain('alignment');
  });

  it('leaves out a word with one sense, or one that is allowed bare', () => {
    const terms = std('capture (institutional)', 'safety (existential)', 'safety (empirical)');
    expect(formatAmbiguousWordsRule(terms, [word('capture'), word('safety', 'preferred_colloquial')])).toBe('');
  });
});
