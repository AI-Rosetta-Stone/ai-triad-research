// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2344: the narrow definition patterns find definitions and little else; the list is capped, newest first, and shows disputes.
import { describe, it, expect } from 'vitest';
import {
  extractDefinitions, groupDefinedTerms, formatDefinedTerms, getDefinedTermsContext, DEFINED_TERMS_LIMIT,
} from './definedTerms.js';
import type { DebateEngineInternals } from './internals.js';

const stmt = (speaker: string, content: string) => ({ speaker, type: 'statement' as const, content });
const terms = (content: string, speaker = 'safetyist') => extractDefinitions([stmt(speaker, content)]).map(d => d.term);

describe('extractDefinitions: the six patterns', () => {
  it('"by X I mean"', () => {
    const [d] = extractDefinitions([stmt('safetyist', 'By capture I mean a regulator that ends up serving the firms it oversees.')]);
    expect(d.term).toBe('capture');
    expect(d.definition).toBe('a regulator that ends up serving the firms it oversees');
  });

  it('"X means"', () => {
    expect(terms('The stopped clock means a review period that pauses when a lab withholds data.')).toEqual(['stopped clock']);
  });

  it('"X refers to"', () => {
    expect(terms('Cooling-off refers to a two-year gap before an official can join a lab.')).toEqual(['cooling-off']);
  });

  it('"X is defined as"', () => {
    expect(terms('A catch rate is defined as the share of planted flaws the audit finds.')).toEqual(['catch rate']);
  });

  it('"what I call X"', () => {
    const [d] = extractDefinitions([stmt('skeptic', 'A body that answers to no lab and no ministry, what I call independence.')]);
    expect(d.term).toBe('independence');
    expect(d.definition).toContain('answers to no lab');
  });

  it('"I use X to mean"', () => {
    expect(terms('I use "audit" to mean an outside test of the lab\'s own safety claims.', 'skeptic')).toEqual(['audit']);
  });

  it('takes a quoted term and strips the quotes', () => {
    expect(terms('The word "capture" means a regulator that serves the firms it oversees.')).toEqual(['capture']);
  });
});

describe('extractDefinitions: what it must not take (a wrong entry makes the next camp skip a definition a reader needs)', () => {
  it('ignores parenthetical glosses and bare "X is a Y"', () => {
    expect(terms('Capture (the regulator serving the regulated) is a danger. A stopped clock is a pause in review.')).toEqual([]);
  });

  it('ignores a claim whose subject is a long clause', () => {
    expect(terms('Allowing labs to self-certify their own models before release means the public carries every risk.')).toEqual([]);
  });

  it('ignores "this means" and "that means"', () => {
    expect(terms('This means the audit finds more flaws. That means we need a second body.')).toEqual([]);
  });

  it('ignores a definition of fewer than three words', () => {
    expect(terms('Capture means bad.')).toEqual([]);
  });

  // Real false entries from the corpus read (t/2344#5), and the consequence guard (Comp-Linguist p/183#258).
  it('ignores a body that states a consequence', () => {
    expect(terms('Slower deployment means millions of patients suffer longer from treatable diseases while regulators debate checklists.')).toEqual([]);
    expect(terms('Rollback means a design choice that can lead to months of outage for users.')).toEqual([]);
    expect(terms('Capture means a result that will increase costs for every small lab.')).toEqual([]);
  });

  it('ignores "reversible", "automated" and "either result" as defined terms', () => {
    expect(terms('Whichever chokepoint wins, an expert body defines what \'reversible\' means and what an \'observable transfer\' is.')).toEqual([]);
    expect(terms('But automated means the real fight is upstream, over the criteria.')).toEqual([]);
    expect(terms('Either result means the state-authority layer fails its own test and should be abandoned.')).toEqual([]);
  });

  it('does not add an ellipsis to a definition that was not cut', () => {
    const [d] = extractDefinitions([stmt('safetyist', 'By capture I mean a regulator that serves the firms it oversees.')]);
    expect(d.definition.endsWith('...')).toBe(false);
  });

  it('ignores the moderator and the user', () => {
    expect(extractDefinitions([{ speaker: 'system', type: 'system', content: 'By capture I mean a regulator serving firms.' }])).toEqual([]);
  });
});

describe('groupDefinedTerms and formatDefinedTerms', () => {
  const defs = (rows: [string, string][]) => extractDefinitions(rows.map(([s, c]) => stmt(s, c)));

  it('lists a term once, with the first definer, when two camps agree on the sense', () => {
    const grouped = groupDefinedTerms(defs([
      ['safetyist', 'By capture I mean a regulator that serves the firms it oversees.'],
      ['skeptic', 'Capture means a regulator serving the firms it oversees.'],
    ]));
    expect(grouped).toHaveLength(1);
    expect(grouped[0].senses.map(s => s.speaker)).toEqual(['safetyist']);
  });

  it('lists both senses when two camps define a term differently, and allows a restatement only to say which', () => {
    const text = formatDefinedTerms(groupDefinedTerms(defs([
      ['safetyist', 'By capture I mean a regulator that serves the firms it oversees.'],
      ['skeptic', 'Capture refers to any rule that favours incumbents over new entrants.'],
    ])));
    expect(text).toContain('Safetyist');
    expect(text).toContain('Skeptic');
    expect(text).toContain('restate a definition only to say which sense you mean');
  });

  it('caps the list at the limit, most recently defined first', () => {
    const rows: [string, string][] = Array.from({ length: DEFINED_TERMS_LIMIT + 3 }, (_, i) => ['safetyist', `By term${i} I mean a thing number ${i} in this debate.`]);
    const text = formatDefinedTerms(groupDefinedTerms(defs(rows)));
    const lines = text.split('\n').filter(l => l.startsWith('- '));
    expect(lines).toHaveLength(DEFINED_TERMS_LIMIT);
    expect(lines[0]).toContain(`term${DEFINED_TERMS_LIMIT + 2}`);
    expect(text).not.toContain('term0:');
  });

  it('shows at most twelve words of a definition and the standalone-reader sentence', () => {
    const text = formatDefinedTerms(groupDefinedTerms(defs([
      ['skeptic', 'By capture I mean one two three four five six seven eight nine ten eleven twelve thirteen fourteen.'],
    ])));
    expect(text).toContain('one two three four five six seven eight nine ten eleven twelve..."');
    expect(text).not.toContain('thirteen');
    expect(text).toContain('A reader may see only your statement');
  });

  it('returns nothing when no term was defined', () => {
    expect(formatDefinedTerms([])).toBe('');
  });
});

describe('getDefinedTermsContext', () => {
  const engine = (defineOnce: boolean | undefined) => ({
    config: { defineOnce },
    session: { transcript: [stmt('safetyist', 'By capture I mean a regulator that serves the firms it oversees.')] },
  }) as unknown as DebateEngineInternals;

  it('is empty when the option is off', () => {
    expect(getDefinedTermsContext(engine(undefined))).toBe('');
    expect(getDefinedTermsContext(engine(false))).toBe('');
  });

  it('lists the transcript\'s definitions when on', () => {
    expect(getDefinedTermsContext(engine(true))).toContain('capture: defined by');
  });
});
