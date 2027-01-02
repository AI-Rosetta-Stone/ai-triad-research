// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { passageName } from './passageName.js';
import { splitDraft } from './parts.js';

const names = (draft: string): string[] => {
  const parts = splitDraft(draft);
  return parts.map((_, i) => passageName(parts, i));
};

describe('passage names', () => {
  it('uses a bill\u2019s section, subsection and headings', () => {
    const bill = [
      'A BILL', '', 'To require disclosures.', '', '    Be it enacted by the Senate,', '',
      'SECTION 1. SHORT TITLE.', '', '    This Act may be cited as the Test Act.', '',
      'SEC. 2. DISCLOSURES FOR AI-GENERATED CONTENT.', '',
      '    (a) Consumer Disclosures.--', '            (1) A system shall disclose AI-generated content.', '',
      '    (b) Working Group.--', '            (1) The Director shall form a group.', '',
      'SEC. 3. EFFECTIVE DATE.', '', '    This Act takes effect in one year.',
    ].join('\n');
    expect(names(bill)).toEqual([
      'Sec. 1: Short title',
      'Sec. 2(a): Consumer Disclosures',
      'Sec. 2(b): Working Group',
      'Sec. 3: Effective date',
    ]);
  });

  it('keeps an acronym the bill writes with capitals elsewhere', () => {
    const bill = 'SEC. 4. RULES ON AI-GENERATED TEXT.\n\n    A provider of AI-generated text shall label it.';
    expect(names(bill)).toEqual(['Sec. 4: Rules on AI-generated text']);
  });

  it('numbers the passages of a draft with no headings', () => {
    expect(names('We should fund audits. They catch faults early.\n\nWe should also publish them. Readers can check.'))
      .toEqual(['Passage 1', 'Passage 2']);
  });

  it('takes a memo\u2019s headings and not its address lines', () => {
    const memo = 'To: the committee\nFrom: staff\n\nBackground\n\nModels are used in hiring. Nobody audits them.\n\n## Proposal\n\nFund an audit office. It reports each year.';
    const got = names(memo);
    expect(got).toContain('Background');
    expect(got).toContain('Proposal');
    expect(got.filter(n => n.startsWith('To:') || n.startsWith('From:'))).toEqual([]);
  });
});
