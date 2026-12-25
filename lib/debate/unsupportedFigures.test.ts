// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { checkFigures, findFigures } from './unsupportedFigures.js';

const read = (text: string) => findFigures(text).map(f => [f.kind, f.value]);

describe('findFigures (t/3394)', () => {
  it.each([
    ['a percentage in digits', 'Speeds rose 20%.', [['percent', 20]]],
    ['a percentage in words', 'a bakery absorbs twenty percent higher transport fees', [['percent', 20]]],
    ['per cent and percentage points', 'Up 6 per cent, or 2.5 percentage points.', [['percent', 6], ['percent', 2.5]]],
    ['a range', 'Between 30 and 40 percent, or 5-7%.', [['percent', 30], ['percent', 40], ['percent', 5], ['percent', 7]]],
    ['money with a symbol', 'New York charges up to $15 daily.', [['money', 15]]],
    ['money in words', 'It costs fifteen dollars, or 50 cents.', [['money', 15], ['money', 0.5]]],
    ['a count', 'It serves 3,000 homes and two hundred shops.', [['count', 3000], ['count', 200]]],
    ['a number joined to its unit', 'It adds 500MW of capacity.', [['count', 500]]],
    ['a scaled count', 'Some 2 million riders.', [['count', 2000000]]],
    ['a range in words as two figures', 'Between ten and twenty percent of trips.', [['percent', 10], ['percent', 20]]],
    ['one number written with "and"', 'Some two hundred and fifty homes.', [['count', 250]]],
    ['money beside a year', 'The charge rose from $9 in 2025 to $15.', [['money', 9], ['money', 15]]],
    ['a percentage beside a year', 'Up from 12% in 2024 to 40%.', [['percent', 12], ['percent', 40]]],
    ['a scale shared by a range', 'It costs between 2 and 3 billion dollars.', [['money', 2000000000], ['money', 3000000000]]],
    ['a currency shared by a range', 'It costs $2 to 3 billion.', [['money', 2000000000], ['money', 3000000000]]],
    ['a range whose ends keep their own scale', 'From 500,000 to 2 million riders.', [['count', 500000], ['count', 2000000]]],
    ['a spaced unit', 'It adds 5 GW.', [['count', 5]]],
  ])('reads %s', (_what, text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it.each([
    ['years and decades', 'Since 2025, and into the 2030s.'],
    ['dates', 'On January 15 and 20 March, or 2025-11-20.'],
    ['ordinals', 'In the 21st century, the 15th time, the twenty-first century.'],
    ['names and ids', 'CO2, GPT-4, PM2.5, 5G, a 3D model, acc-beliefs-002.'],
    ['small bare counts', 'Both of the 2 camps make three points.'],
    ['section and list numbers', 'Section 230 and Title 42.\n12. A list item.'],
    ['times', 'Open 24/7 from 18:30.'],
    ['vague amounts', 'Thousands of new daily riders.'],
  ])('ignores %s', (_what, text) => {
    expect(read(text)).toEqual([]);
  });

  it('keeps the sentence each figure stands in', () => {
    expect(findFigures('Trains help. London bus speeds rose by twenty percent. Fine.')[0]).toMatchObject({ text: 'twenty percent', sentence: 'London bus speeds rose by twenty percent.' });
  });
});

describe('checkFigures (t/3394)', () => {
  it('flags the rehearsal\'s bakery sentence against material that does not state it', () => {
    const check = checkFigures('The bakery absorbs twenty percent higher transport fees.', ['A congestion charge raises transport costs for small firms.']);
    expect(check).toEqual({ found: 1, unsupported: [{ text: 'twenty percent', kind: 'percent', sentence: 'The bakery absorbs twenty percent higher transport fees.' }] });
  });

  it('takes the same value and kind as support, however written', () => {
    expect(checkFigures('Up 20%.', ['a rise of twenty percent']).unsupported).toEqual([]);
    for (const turn of ['$1.2 billion', '$1.2bn', '$1,200 million', '1.2 billion dollars']) expect(checkFigures(turn, ['It cost $1.2 billion.']).unsupported, turn).toEqual([]);
  });

  it('does not take another kind or currency as support', () => {
    expect(checkFigures('Fees rose 20 percent.', ['It costs 20 dollars.']).unsupported).toHaveLength(1);
    expect(checkFigures('It costs €15.', ['It costs $15.']).unsupported).toHaveLength(1);
  });
});
