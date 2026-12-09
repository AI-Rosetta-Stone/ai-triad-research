// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1700: the scroll-spy rule (spec docs/ux/debate-outline-scroll-spy.md §1).

import { describe, it, expect } from 'vitest';
import { currentOutlineIndex, groupIndexOf, isAtBottom } from './outlineSpy';

const LINE = 200; // 25 % of an 800 px scroller

describe('currentOutlineIndex', () => {
  it('is the first item when nothing has reached the reading line yet', () => {
    expect(currentOutlineIndex([300, 900, 1500], LINE, false)).toBe(0);
  });
  it('is the last anchor at or above the line; one exactly on the line counts', () => {
    expect(currentOutlineIndex([-900, -100, 250, 900], LINE, false)).toBe(1);
    expect(currentOutlineIndex([-900, -100, LINE, 900], LINE, false)).toBe(2);
  });
  it('a tie goes to the later item: the Round wins over its Cross-examination heading (most specific)', () => {
    // Synthesis, Opening, Cross-examination, Round 1 (same anchor as Cross-examination), Round 2
    expect(currentOutlineIndex([-2000, -900, -50, -50, 600], LINE, false)).toBe(3);
  });
  it('follows the page, not the outline order: a grouped fact check that sits between turns is current where it sits', () => {
    // Opening, Cross-examination, Round 1, Round 2, Fact Check (group), Fact Check 1 (anchor between Round 1 and Round 2)
    expect(currentOutlineIndex([-1500, -1000, -1000, 700, -300, -300], LINE, false)).toBe(5);
    expect(currentOutlineIndex([-1500, -1000, -1000, 100, -300, -300], LINE, false)).toBe(3);
  });
  it('at the very bottom the lowest anchor is current, even when its heading never reaches the line (Terms)', () => {
    expect(currentOutlineIndex([-2000, -600, 500], LINE, true)).toBe(2);
  });
  it('skips anchors that are not on the page', () => {
    expect(currentOutlineIndex([-600, null, 400], LINE, false)).toBe(0);
    expect(currentOutlineIndex([null, -100, null], LINE, false)).toBe(1);
  });
  it('returns -1 for no items, and 0 when no anchor is on the page', () => {
    expect(currentOutlineIndex([], LINE, false)).toBe(-1);
    expect(currentOutlineIndex([null, null], LINE, false)).toBe(0);
  });
});

describe('groupIndexOf', () => {
  const kinds = ['section', 'section', 'round', 'round', 'section', 'factcheck'] as const;
  it("is the nearest section above a child item", () => {
    expect(groupIndexOf(kinds, 3)).toBe(1);
    expect(groupIndexOf(kinds, 5)).toBe(4);
  });
  it('(D) every fact check under the group points to the same Fact Check heading, not to the fact check above it', () => {
    const fc = ['section', 'section', 'round', 'section', 'factcheck', 'factcheck', 'section'] as const;
    expect(groupIndexOf(fc, 4)).toBe(3);
    expect(groupIndexOf(fc, 5)).toBe(3);
    expect(groupIndexOf(fc, 6)).toBe(-1); // Terms, a section
  });
  it('is -1 for a section, and for no current item', () => {
    expect(groupIndexOf(kinds, 1)).toBe(-1);
    expect(groupIndexOf(kinds, -1)).toBe(-1);
  });
});

describe('isAtBottom', () => {
  it('is true only for a scroller that can scroll and has reached its end', () => {
    expect(isAtBottom(1200, 800, 2000)).toBe(true);
    expect(isAtBottom(1199, 800, 2000)).toBe(true); // fractional allowance
    expect(isAtBottom(1000, 800, 2000)).toBe(false);
  });
  it('is false for a debate that fits without scrolling, so its first item stays current', () => {
    expect(isAtBottom(0, 800, 800)).toBe(false);
    expect(isAtBottom(0, 800, 500)).toBe(false);
  });
});
