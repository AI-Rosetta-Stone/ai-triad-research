// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895 mutation pins (Quality p/132#326): the article rule, the citation grammar, the capital after a leading sub-claim id, the accelerationist
// possessive, and a sub-claim the map lists on its own. Each test fails on the mutant it names.
import { describe, it, expect } from 'vitest';
import { cleanReaderText } from './synthesisReaderText.js';

const CAMP: Record<string, string> = { C9: 'Safetyist', C3: 'Skeptic', C5: 'Accelerationist', C12: 'Skeptic', C12b: 'Safetyist' };
const clean = (t: string) => cleanReaderText(t, id => CAMP[id]).text;

describe('"the" before an id: case and word boundary', () => {
  it('a capital "The" before an id brings no second article', () => {
    expect(clean('The C9 holds.')).toBe("The Safetyist's claim holds.");
    expect(clean('The C9 attacks C3.')).toBe("The Safetyist's claim attacks the Skeptic's claim.");
  });
  it('a word that only ends in "the" (bathe, lathe) does not count as the article', () => {
    expect(clean('We bathe C9 daily.')).toBe("We bathe the Safetyist's claim daily.");
    expect(clean('A lathe C9 shows.')).toBe("A lathe the Safetyist's claim shows.");
  });
});

describe('citation parentheses: the whole grammar', () => {
  const cite = (inner: string) => clean(`The counter (${inner}) holds.`);
  it.each(['C12b', 'C9, C12b', 'C12b, C9', 'C9; C3', 'C9 & C3', 'C9, C3, C5', 'C9 and C3 and C5', ' C9 ', '( C9, C3 )'.slice(1, -1)])('(%s) is dropped with its leading space and nothing else', inner => {
    expect(cite(inner)).toBe('The counter holds.');
  });
  it('an unclosed parenthesis is not dropped (the id inside is reworded instead)', () => {
    expect(clean('The counter (C9 and more holds.')).toBe("The counter (the Safetyist's claim and more holds.");
  });
});

describe('a sentence that starts with a sub-claim id', () => {
  it('keeps the capital: "C12b attacks C3." -> "The Safetyist\'s claim attacks the Skeptic\'s claim."', () => {
    expect(clean('C12b attacks C3.')).toBe("The Safetyist's claim attacks the Skeptic's claim.");
    const unlisted = cleanReaderText('C3b attacks C9.', id => CAMP[id]).text;
    expect(unlisted).toBe("The Skeptic's claim attacks the Safetyist's claim.");
  });
});

describe('camp possessive and sub-claim lookup', () => {
  it('after "the accelerationist\'s" an id reads "claim"', () => {
    expect(clean("the accelerationist's C9 is stronger.")).toBe("the accelerationist's claim is stronger.");
  });
  it('a sub-claim the map lists on its own uses its own camp, not its parent\'s', () => {
    expect(clean('See C12b.')).toBe("See the Safetyist's claim.");
    expect(clean('See C12.')).toBe("See the Skeptic's claim.");
  });
});
