// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (t/1801 item 2): the short debate name over real debate titles (shapes taken from the debates in use). The expected strings pin today's rules;
// Design's t/1802 spec may change the rule order, and these change with it.

import { describe, it, expect } from 'vitest';
import { shortTitle } from './shortTitle';

const NAIICP = '"The United States Congress should establish a National AI Injury Compensation Program (NAIICP), modeled on the National Vaccine Injury Compensation Program (VICP), to grant limited liability immunity to AI developers in exchange for a mandatory excise tax"';

const REAL: Array<[string, string]> = [
  [NAIICP, 'US: NAIICP'],
  ['How should democratic nations govern AI development?', 'Democratic nations…'],
  ['Artificial intelligence platforms should be legally required to disclose training data', 'Artificial…'],
  ['Under what conditions can a tiered AI liability framework shift incentives toward safety', 'Tiered AI liability…'],
  ['Under what governance conditions could a six-month pause on frontier AI development effectively shift research incentives', 'Six-month pause on…'],
  ['Senator Sanders ASI ban bill', 'Senator Sanders ASI…'],
  ['Capability Profile Inspection', 'Capability Profile…'],
  ['Discuss: https://www.nytimes.com/2026/09/05/opinion/ai-safety', 'Discuss: nytimes.com'],
  ['Because AI models are inherently unpredictable and carry systemic risk', 'Because AI models…'],
];

describe('shortTitle over real debate titles', () => {
  it.each(REAL)('%s', (title, expected) => {
    expect(shortTitle(title).short).toBe(expected);
  });

  it('is never longer than max, and keeps the full title (trimmed) for the tooltip and accessible name', () => {
    for (const [title] of REAL) {
      const { short, full } = shortTitle(`  ${title}  `);
      expect(short.length).toBeLessThanOrEqual(20);
      expect(full).toBe(title.trim());
    }
  });

  it('is deterministic', () => {
    for (const [title] of REAL) expect(shortTitle(title)).toEqual(shortTitle(title));
  });
});

describe('shortTitle rules', () => {
  it('a title that already fits is shown whole, without its quotes and with no ellipsis', () => {
    expect(shortTitle('"AI and jobs"').short).toBe('AI and jobs');
    expect(shortTitle('Exactly twenty chars').short).toBe('Exactly twenty chars');
  });

  it('a defined acronym wins over a blind cut; the subject initialism is added only when it fits', () => {
    expect(shortTitle('The European Union should adopt a Frontier Model Registry (FMR) for every lab in the world').short).toBe('EU: FMR');
    expect(shortTitle('Whether Parliament should create the Statutory Oversight Authority (SOA) for AI').short).toBe('SOA');
    expect(shortTitle('The United States should create the Artificial Intelligence Safety Office (AISO)', 6).short).toBe('AISO');
  });

  it('a lead-in is dropped, repeatedly, but never to nothing', () => {
    expect(shortTitle('How should the state regulate large language model deployment').short).toBe('State regulate…');
    expect(shortTitle('Should', 3).short).toBe('Sh…');
  });

  it('cuts at a word boundary, and hard-cuts a word longer than the room', () => {
    expect(shortTitle('Supercalifragilisticexpialidocious').short).toBe('Supercalifragilisti…');
    expect(shortTitle('Alignment tax across frontier labs').short).toBe('Alignment tax…');
  });

  it('honours another max', () => {
    expect(shortTitle('Senator Sanders ASI ban bill', 10).short.length).toBeLessThanOrEqual(10);
    expect(shortTitle('Senator Sanders ASI ban bill', 40).short).toBe('Senator Sanders ASI ban bill');
  });

  it('an empty title gives an empty label', () => {
    expect(shortTitle('   ')).toEqual({ short: '', full: '' });
  });
});
