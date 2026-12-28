// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { lostInEdit } from './editLosses.js';
import { runReadabilityEditPass } from './readabilityEditPass.js';

const DOCS = { d1: { title: 'Frontier AI Auditing', resolved_url: 'https://example.org/audit' } };
const FILLER = 'Institutional accountability considerations necessitate comprehensive regulatory implementation, '
  + 'notwithstanding organizational characterizations regarding technological personhood determinations.';
const DRAFT = `${FILLER} Frontier AI Auditing found that 45 million users were affected (https://example.org/audit).`;
const SIMPLE = 'Firms must answer for harm. A named person stays in charge. That keeps the duty clear to all.';
const KEPT = `${SIMPLE} Frontier AI Auditing found that 45M users were hit (https://example.org/audit).`;

const edit = (statement: string) =>
  runReadabilityEditPass(DRAFT, 'policymakers', async () => JSON.stringify({ statement }), 'm', 'Skeptic', false, DOCS);

describe('the readability edit may not drop a figure, a link or a named source (t/3624)', () => {
  it.each([
    ['a figure', KEPT.replace('45M users', 'many users'), 'figure 45 million'],
    ['a link', KEPT.replace(' (https://example.org/audit)', ''), 'link https://example.org/audit'],
    ['a source title', KEPT.replace('Frontier AI Auditing', 'One report'), 'source "Frontier AI Auditing"'],
  ])('keeps the draft when the edit drops %s, and says what was lost', async (_what, edited, named) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await edit(edited);
    expect(result.statement).toBe(DRAFT);
    expect(result.editing_meta.edited).toBe(false);
    expect(warn.mock.calls.flat().join(' ')).toContain(named);
    warn.mockRestore();
  });

  it('uses an edit that keeps them all, a respelled figure included', async () => {
    const result = await edit(KEPT);
    expect(result.statement).toBe(KEPT);
    expect(result.editing_meta.edited).toBe(true);
  });

  it('counts a percentage that became a bare number as lost', () => {
    expect(lostInEdit('Costs rose 40% last year.', 'Costs rose by 40 last year.')).toEqual(['figure 40%']);
  });

  it('asks nothing of a title or a link the draft never had', () => {
    expect(lostInEdit('A plain point.', 'A point.', DOCS)).toEqual([]);
  });
});
