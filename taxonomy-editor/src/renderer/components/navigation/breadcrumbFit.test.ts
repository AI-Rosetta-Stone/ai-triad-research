// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767 (docs/ux/debate-three-views.md §7): the shrink order as a pure function of crumb widths. Shape under test is the PI's example:
//   Debate > {title} > Brief > Cross examination > Round 2   (5 crumbs, the first 2 the place's own, subStart = 2).
import { describe, it, expect } from 'vitest';
import { planBreadcrumb, roles, type FitInput } from './breadcrumbFit';

// widths include each crumb's separator
const FIVE = [60, 300, 70, 160, 90]; // Debate, title, Brief, Cross examination, Round 2  = 680
const base = (over: Partial<FitInput> = {}): FitInput => ({ widths: FIVE, subStart: 2, available: 680, minTitle: 90, minGroup: 60, moreWidth: 30, ...over });

describe('roles (which crumb is which)', () => {
  it('names title, group and the collapsible range for the 5-crumb example', () => {
    expect(roles(5, 2)).toEqual({ title: 1, group: 3, firstCollapsible: 2, lastCollapsible: 3 });
  });
  it('with a single view crumb before the deepest there is no separate group', () => {
    expect(roles(4, 2)).toEqual({ title: 1, group: -1, firstCollapsible: 2, lastCollapsible: 2 });
  });
  it('with only the deepest sub-crumb nothing can collapse', () => {
    expect(roles(3, 2)).toEqual({ title: 1, group: -1, firstCollapsible: -1, lastCollapsible: -1 });
  });
  it('without sub-crumbs there is no trail', () => {
    expect(roles(2, 2)).toEqual({ title: -1, group: -1, firstCollapsible: -1, lastCollapsible: -1 });
  });
});

describe('planBreadcrumb: the shrink order (5-crumb example)', () => {
  it('fits: nothing changes', () => {
    expect(planBreadcrumb(base())).toEqual({ titleMax: null, groupMax: null, collapsed: false });
    expect(planBreadcrumb(base({ available: 900 }))).toEqual({ titleMax: null, groupMax: null, collapsed: false });
  });

  it('1. over by a little: only the title ellipsizes, by exactly the overflow', () => {
    expect(planBreadcrumb(base({ available: 640 }))).toEqual({ titleMax: 260, groupMax: null, collapsed: false });
  });

  it('1. the title may go down to its minimum and no further before the group moves', () => {
    expect(planBreadcrumb(base({ available: 470 }))).toEqual({ titleMax: 90, groupMax: null, collapsed: false }); // over 210 = title room 210
  });

  it('2. then the group ellipsizes (title at its minimum)', () => {
    expect(planBreadcrumb(base({ available: 440 }))).toEqual({ titleMax: 90, groupMax: 130, collapsed: false }); // over 240: 210 from title, 30 from group
  });

  it('2. the group may go down to its minimum', () => {
    expect(planBreadcrumb(base({ available: 370 }))).toEqual({ titleMax: 90, groupMax: 60, collapsed: false }); // over 310: 210 + 100
  });

  it('3. when the title and the group are both at their minimum and it still does not fit, view and group fold into the … menu', () => {
    // total 680, available 369: over 311 > title room 210 + group room 100. folded = Brief 70 + Cross examination 160 = 230;
    // left = Debate 60 + title 300 + Round 2 90 + more 30 = 480, over by 111, so the title shows 300 - 111 = 189 (it is not pinned at its minimum any more).
    expect(planBreadcrumb(base({ available: 369 }))).toEqual({ titleMax: 189, groupMax: null, collapsed: true });
  });

  it('3. the title never goes below its minimum, however narrow; Debate and the deepest crumb are never in the folded range', () => {
    expect(planBreadcrumb(base({ available: 270 }))).toEqual({ titleMax: 90, groupMax: null, collapsed: true });
    const r = roles(5, 2);
    expect([0, 4].some(i => i >= r.firstCollapsible && i <= r.lastCollapsible)).toBe(false);
  });

  it('4. when the title cannot keep its minimum even with view and group folded, it folds too (t/1791)', () => {
    // folded view+group leave Debate 60 + title + Round 2 90 + more 30; the title at its minimum 90 needs 270
    expect(planBreadcrumb(base({ available: 269 }))).toEqual({ titleMax: null, groupMax: null, collapsed: true, titleFolded: true });
    expect(planBreadcrumb(base({ available: 100 }))).toEqual({ titleMax: null, groupMax: null, collapsed: true, titleFolded: true });
    expect(planBreadcrumb(base({ available: 270 })).titleFolded).toBeUndefined();
  });

  it('3. folding only happens past the exact threshold (the group at its minimum still fits at 370)', () => {
    expect(planBreadcrumb(base({ available: 370 })).collapsed).toBe(false);
    expect(planBreadcrumb(base({ available: 369 })).collapsed).toBe(true);
  });

  it('the group is not touched before the title has given everything', () => {
    for (const available of [679, 600, 500, 471]) expect(planBreadcrumb(base({ available })).groupMax).toBeNull();
  });
});

describe('planBreadcrumb: other shapes', () => {
  it('4 crumbs (Debate > title > Report > Disputes): no separate group; the title gives, then Report folds', () => {
    const widths = [60, 300, 70, 90]; // 520
    expect(planBreadcrumb({ widths, subStart: 2, available: 400, minTitle: 90, minGroup: 60, moreWidth: 30 })).toEqual({ titleMax: 180, groupMax: null, collapsed: false });
    expect(planBreadcrumb({ widths, subStart: 2, available: 270, minTitle: 90, minGroup: 60, moreWidth: 30 })).toEqual({ titleMax: 90, groupMax: null, collapsed: true });
    expect(planBreadcrumb({ widths, subStart: 2, available: 250, minTitle: 90, minGroup: 60, moreWidth: 30 })).toEqual({ titleMax: null, groupMax: null, collapsed: true, titleFolded: true });
  });

  it('3 crumbs (Debate > title > deepest): nothing but the title can fold, and it does once it cannot keep its minimum (t/1791)', () => {
    const widths = [60, 300, 90]; // 450
    expect(planBreadcrumb({ widths, subStart: 2, available: 300, minTitle: 90, minGroup: 60, moreWidth: 30 })).toEqual({ titleMax: 150, groupMax: null, collapsed: false });
    expect(planBreadcrumb({ widths, subStart: 2, available: 200, minTitle: 90, minGroup: 60, moreWidth: 30 })).toEqual({ titleMax: null, groupMax: null, collapsed: true, titleFolded: true });
  });

  it('no sub-trail: the plan is empty whatever the width (the crumb CSS ellipsizes as before)', () => {
    expect(planBreadcrumb({ widths: [60, 300], subStart: 2, available: 100, minTitle: 90, minGroup: 60, moreWidth: 30 })).toEqual({ titleMax: null, groupMax: null, collapsed: false });
  });

  it('only the deepest sub-crumb: nothing to fold; the plan leaves it to the title cap and the deepest ellipsizes by CSS', () => {
    expect(planBreadcrumb({ widths: [60, 300, 90], subStart: 2, available: 300, minTitle: 90, minGroup: 60, moreWidth: 30 })).toEqual({ titleMax: 150, groupMax: null, collapsed: false });
  });
});
