// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Bill headings as text pasted from a PDF leaves them (t/3984).
import { describe, expect, it } from 'vitest';
import { splitDraft, withSectionHeading } from './parts.js';

/** What is put above the passage that starts with `opening`. */
function headingAbove(draft: string, opening: string): string {
  const parts = splitDraft(draft);
  const part = parts.find(p => p.text.trim().startsWith(opening))!;
  return withSectionHeading(parts, part.id).slice(0, -part.text.length).trim();
}

const bill = (heading: string[], first: string[], second: string[]) => [...heading, '', ...first, '', ...second].join('\n');

describe('the heading put above a passage', () => {
  it('is whole when blank lines split it', () => {
    const draft = bill(
      ['SEC. 3. ASSESSING THE IMPACT OF AUTOMATED DECISION', '', 'SYSTEMS AND AUGMENTED CRITICAL DECISION PROCESSES.'],
      ['(a) ACTS PROHIBITED.\u2014It is unlawful to violate a rule.'],
      ['(b) REGULATIONS.\u2014The Commission shall write rules.'],
    );
    expect(headingAbove(draft, '(b)')).toBe('SEC. 3. ASSESSING THE IMPACT OF AUTOMATED DECISION SYSTEMS AND AUGMENTED CRITICAL DECISION PROCESSES.');
  });

  it('stops at its period, and at a line that is not in capitals', () => {
    const closed = bill(['SEC. 4. REPORTS.', '', '2'], ['(a) IN GENERAL.\u2014Report yearly.'], ['(b) PUBLIC.\u2014Publish it.']);
    expect(headingAbove(closed, '(b)')).toBe('SEC. 4. REPORTS.');
    const open = bill(['SEC. 5. GUIDANCE', '', 'The Commission may issue guidance.'], ['(a) IN GENERAL.\u2014It may.'], ['(b) LIMITS.\u2014It may not.']);
    expect(headingAbove(open, '(b)')).toBe('SEC. 5. GUIDANCE');
  });

  it('takes nothing after its period, however many capital lines follow', () => {
    const draft = bill(['SEC. 4. REPORTS.', '', 'UNITED STATES SENATE'], ['(a) IN GENERAL.\u2014Report yearly.'], ['(b) PUBLIC.\u2014Publish it.']);
    expect(headingAbove(draft, '(b)')).toBe('SEC. 4. REPORTS.');
  });

  it('takes no page number and no list item while it is still open', () => {
    for (const line of ['2', '1. ANY COVERED ENTITY', '(A) SCOPE', '(IV) SCOPE']) {
      const draft = bill(['SEC. 6. REPORTING', '', line], ['(a) IN GENERAL.\u2014Report yearly.'], ['(b) PUBLIC.\u2014Publish it.']);
      expect(headingAbove(draft, '(b)')).toBe('SEC. 6. REPORTING');
    }
  });

  it('does not run a group heading into the section under it', () => {
    const draft = bill(['TITLE I', '', 'SEC. 2. SHORT TITLE.'], ['(a) IN GENERAL.\u2014Name it.'], ['(b) USE.\u2014Use it.']);
    expect(headingAbove(draft, '(b)')).toBe('SEC. 2. SHORT TITLE.');
  });

  it('is not a wrapped line that carries a printed line number', () => {
    const draft = bill(
      ['SEC. 8. RESOURCES AND AUTHORITIES.'],
      ['(a) IN GENERAL.\u2014Funds are authorized.', '', '(b) ADDITIONAL PERSONNEL IN THE BUREAU OF', '', '8 CONSUMER PROTECTION.\u2014', '', 'The Chair may appoint staff.'],
      ['(c) OFFICE.\u2014There is an office.'],
    );
    expect(headingAbove(draft, '(c)')).toBe('SEC. 8. RESOURCES AND AUTHORITIES.');
  });

  it('still takes a numbered line as a heading in a draft that is not a bill', () => {
    const draft = '4 Appeals\n\nA person may appeal a decision. The office answers within a month.\n\nThe answer is published. Anyone may read it.';
    expect(headingAbove(draft, 'The answer')).toBe('4 Appeals');
  });
});
