// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { DraftWords } from './DraftWords';

afterEach(cleanup);

const section = 'A library’s clerk may lend seed.\n   The borrower is asked to return "surplus" seed.';
const marked = (said: string) => {
  const { container } = render(<p><DraftWords said={said} text={section} /></p>);
  expect(container.textContent).toBe(said);
  return [...container.querySelectorAll('.draft-words')].map(e => e.textContent);
};

describe('words quoted from the draft (t/3992)', () => {
  it('marks a quoted span the section holds, over line breaks and either style of mark', () => {
    expect(marked('It says “may lend seed. The borrower” and stops.')).toEqual(['“may lend seed. The borrower”']);
    expect(marked("I object to 'A library's clerk' deciding.")).toEqual(["'A library's clerk'"]);
    expect(marked('The word "asked to return," is weak.')).toEqual(['"asked to return,"']);
  });

  it('leaves a quote the section does not hold, and an apostrophe, as plain words', () => {
    expect(marked('A reader would call it “a loan of last resort”.')).toEqual([]);
    expect(marked("The clerk's power and the borrower's duty are unclear.")).toEqual([]);
  });
});
