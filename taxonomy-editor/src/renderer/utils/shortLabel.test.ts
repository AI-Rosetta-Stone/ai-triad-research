// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (docs/ux/debate-round2-breadcrumb-outline.md §1): the short label over the spec's table of real debate titles, plus each rule and the invariants.
// A title whose label changes in a later edit must be a deliberate change here.

import { describe, it, expect } from 'vitest';
import { shortLabel } from './shortLabel';

const NAIICP = '"The United States Congress should establish a National AI Injury Compensation Program (NAIICP), modeled on the National Vaccine Injury Compensation Program (VICP), to grant limited liability immunity to AI developers in exchange for a mandatory excise tax and adherence to tiered federal safety standards."';

const TABLE: Array<[string, string]> = [
  [NAIICP, 'US: NAIICP'],
  ['Senator Sanders ASI ban bill', 'Senator Sanders ASI…'],
  ['Should frontier labs be required to hold their model weights in a public-interest escrow?', 'Frontier labs…'],
  ['Under what governance conditions could a six-month pause on frontier AI development effectively shift research incentives', 'Governance…'],
  ['sanders.senate.gov/wp-content/uploads/Ban-Artificial-Superintelligence-Act-Release-Summary.pdf', 'sanders.senate.gov'],
  ['AI pause', 'AI pause'],
];

describe('shortLabel: the spec table', () => {
  it.each(TABLE)('%s', (title, expected) => {
    expect(shortLabel(title).short).toBe(expected);
  });

  it('is never longer than 20, keeps the full trimmed title, and is deterministic', () => {
    for (const [title] of TABLE) {
      const a = shortLabel(`  ${title}  `);
      expect(a.short.length).toBeLessThanOrEqual(20);
      expect(a.full).toBe(title.trim());
      expect(shortLabel(title)).toEqual(shortLabel(title));
    }
  });
});

describe('shortLabel: the rules', () => {
  it('1 cleans quotes, markdown marks and a trailing full stop; 2 a title that fits is used as written', () => {
    expect(shortLabel('"AI and jobs."').short).toBe('AI and jobs');
    expect(shortLabel('**AI  and   jobs**').short).toBe('AI and jobs');
    expect(shortLabel('Exactly twenty chars').short).toBe('Exactly twenty chars');
  });

  it('3 a web address gives its host without www; a host over 20 is cut like any text', () => {
    expect(shortLabel('https://www.example.org/a/b?c=d').short).toBe('example.org');
    expect(shortLabel('really-long-subdomain.example-agency.gov/report.pdf').short).toBe('really-long-subdoma…');
  });

  it('4 a defined acronym wins; a jurisdiction prefix only when the title begins with one and it fits; the acronym must follow a phrase; later ones are ignored', () => {
    expect(shortLabel('The European Union should adopt a Frontier Model Registry (FMR) for every lab in the world').short).toBe('EU: FMR');
    expect(shortLabel('US regulators should adopt a Frontier Model Registry (FMR) now and (XYZ) later').short).toBe('US: FMR');
    expect(shortLabel('The United Kingdom needs a Statutory Oversight Authority (SOA) for frontier AI').short).toBe('UK: SOA');
    expect(shortLabel('Parliament should create the Statutory Oversight Authority (SOA) for frontier AI').short).toBe('SOA');
    expect(shortLabel('The United Nations should create the Global AI Safety Office (GASO)', 7).short).toBe('GASO');
    expect(shortLabel('(ABC) is the whole of this unnecessarily long debate title for testing').short).not.toBe('ABC');
    expect(shortLabel('A phrase (AB) that is too short an acronym to count as one here').short).toBe('Phrase (AB) that…');
  });

  it('5 strips lead-ins repeatedly from the start, never to nothing', () => {
    expect(shortLabel('How should the state regulate large language model deployment').short).toBe('State regulate…');
    expect(shortLabel('Should', 3).short).toBe('Sh…');
  });

  it('6 cuts at a word boundary within 19 characters, drops trailing stop words and punctuation, cuts a first word that is too long', () => {
    expect(shortLabel('Supercalifragilisticexpialidocious').short).toBe('Supercalifragilisti…');
    expect(shortLabel('Alignment tax across frontier labs').short).toBe('Alignment tax…');
    expect(shortLabel('Compute thresholds for the training of frontier models').short).toBe('Compute thresholds…');
    expect(shortLabel('Open weights, and the risks of release').short).toBe('Open weights…');
  });

  it('the boundary: exactly 20 characters is kept whole, 21 is cut', () => {
    expect(shortLabel('Twenty chars exactly!').short).toBe('Twenty chars…');
    expect(shortLabel('Exactly twenty chars').short).toBe('Exactly twenty chars');
  });

  it('exactly 20 characters is kept whole even where a later rule would change it (the lead-in is not stripped)', () => {
    expect('The future of AI now'.length).toBe(20);
    expect(shortLabel('The future of AI now').short).toBe('The future of AI now');
    expect(shortLabel('The future of AI now?').short).toBe('Future of AI now?');
  });

  it('7 never empty: the fallback label', () => {
    expect(shortLabel('   ')).toEqual({ short: 'Debate', full: '' });
    expect(shortLabel('""', 20, 'Chat').short).toBe('Chat');
  });

  it('honours another max', () => {
    expect(shortLabel('Senator Sanders ASI ban bill', 10).short.length).toBeLessThanOrEqual(10);
    expect(shortLabel('Senator Sanders ASI ban bill', 40).short).toBe('Senator Sanders ASI ban bill');
  });
});
