// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3793: opposition that no listed problem carries is said wherever the part is shown or handed on.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { agendaViewOf } from './draftAgendaModel';
import JSZip from 'jszip';
import { sheetRows, spreadsheetOf } from './draftExport';
import { problemsViewOf, unlistedLine } from './draftProblemsModel';
import { ProblemsTable } from './ProblemsTable';
import { ProblemsToFix } from './ProblemsToFix';

const part = (over: Partial<DraftPart> = {}): DraftPart => ({ id: 'P1', title: 'Appeals', text: 'T.', after: '', state: 'done', entry_ids: [], problems: [], unlisted_opposition: ['saf'], ...over });
const draft: DraftTest = { agenda: ['P1'], parts: [part()] };
const camps = [{ id: 'saf', label: 'Safetyist' }, { id: 'skp', label: 'Skeptic' }];
const label = (id: string) => camps.find(c => c.id === id)?.label ?? id;
const LINE = 'Part 1: No problem listed. Safetyist still opposes this part, but no listed problem says why.';

afterEach(cleanup);

describe('unlisted opposition', () => {
  it('of a part edited since, speaks of the earlier text (t/3839)', () => {
    const edited = part({ unlisted_opposition: ['saf', 'skp'], debated_text: 'Old.' });
    expect(unlistedLine(edited, label, 'this part')).toBe('Safetyist and Skeptic opposed the earlier text of this part, and no listed problem said why.');
    expect(unlistedLine(part({ debated_text: 'Old.' }), label, 'it')).toBe('Safetyist opposed the earlier text of it, and no listed problem said why.');
  });

  it('names one or two viewpoints, and only on a debated part', () => {
    expect(unlistedLine(part({ unlisted_opposition: ['saf', 'skp'] }), label, 'this part')).toBe('Safetyist and Skeptic still oppose this part, but no listed problem says why.');
    expect(unlistedLine(part({ state: 'stopped' }), label, 'it')).toBeNull();
  });
  it('never lets an empty list read as clean', () => {
    expect(problemsViewOf(draft).summary).toContain('no problem listed, but some objections remain');
    const [line] = agendaViewOf(draft, camps).onAgenda;
    expect(line.status).toBe('Done');
    expect(line.reading).toEqual(['No problem listed.', 'Safetyist still opposes this part, but no listed problem says why.']);
  });
  it('names the viewpoint, not its id, in the spreadsheet file', async () => {
    const zip = await JSZip.loadAsync(await spreadsheetOf(draft, label, ['Safetyist']));
    expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('Safetyist still opposes it');
  });
  it('does not call a part empty when it has a problem, and never calls a changed part Done', () => {
    const problem = { id: 'x', title: 'No appeal', quote: 'T.', what: 'W.', entry_ids: [] } as unknown as NonNullable<DraftPart['problems']>[number];
    const [withProblem] = agendaViewOf({ agenda: ['P1'], parts: [part({ problems: [problem] })] }, camps).onAgenda;
    expect(withProblem.reading).toEqual(['This part was not double-checked by a second AI.', 'Safetyist still opposes this part, but no listed problem says why.']);
    const [changed] = agendaViewOf({ agenda: ['P1'], parts: [part({ debated_text: 'Earlier.' })] }, camps).onAgenda;
    expect(changed.status).toBe('Text changed since debated \u00b7 0 problems in the earlier text');
  });
  it('says it above the table', () => {
    render(<ProblemsTable draft={draft} open={[]} campLabel={label} viewpoints={['Safetyist']} onOpen={() => {}} />);
    expect(screen.getByText('Part 1: No problem listed. Safetyist still opposes it, but no listed problem says why.')).toBeTruthy();
  });
  it('says it under the problems and at the head of the spreadsheet', () => {
    render(<ProblemsToFix draft={draft} campLabel={label} viewpoints={['Safetyist']} actions={{ onAnswer: () => true }} />);
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(sheetRows(draft, ['Safetyist'], label).map(r => r[0])).toContain('Part 1: No problem listed. Safetyist still opposes it, but no listed problem says why.');
  });
});

describe('a list the second reader did not check (t/3862)', () => {
  const problem = { id: 'a', title: 'Gap', what: 'W.', quote: 'T.', raised_by: [], entry_ids: [], fixes: [] };
  const UNCHECKED = 'This part was not double-checked by a second AI.';
  const LISTED = 'Part 1: not double-checked by a second AI.';
  const of = (over: Partial<DraftPart>): DraftTest => ({ agenda: ['P1'], parts: [part({ unlisted_opposition: undefined, problems: [problem], ...over })] });

  it('says so on the agenda, under the problems and in the spreadsheet', () => {
    expect(agendaViewOf(of({}), camps).onAgenda[0].reading).toEqual([UNCHECKED]);
    expect(sheetRows(of({}), ['Safetyist']).map(r => r[0])).toContain(LISTED);
    render(<ProblemsToFix draft={of({})} campLabel={label} viewpoints={['Safetyist']} actions={{ onAnswer: () => true }} />);
    expect(screen.getByText(LISTED).className).toBe('dp-warning');
  });
  it('says nothing for a checked list, or one made only of wording notes', () => {
    expect(agendaViewOf(of({ checked_by: 'gemini' } as Partial<DraftPart>), camps).onAgenda[0].reading).toEqual([]);
    expect(agendaViewOf(of({ problems: [{ ...problem, from_wording: true }] }), camps).onAgenda[0].reading).toEqual([]);
  });
});

describe('unchecked with every problem set aside (Design, p/14#912)', () => {
  it('still says no problem is listed, so it never reads as clean', () => {
    const problems = [{ id: 'a', title: 'Gap', what: 'W.', quote: 'T.', raised_by: [], entry_ids: [], fixes: [], answer: { kind: 'not_a_problem' as const } }];
    const draft: DraftTest = { agenda: ['P1'], parts: [part({ unlisted_opposition: undefined, problems })] };
    expect(agendaViewOf(draft, camps).onAgenda[0].reading).toEqual(['No problem listed.', 'This part was not double-checked by a second AI.']);
    expect(sheetRows(draft, ['Safetyist']).map(r => r[0])).toContain('Part 1: No problem listed. Not double-checked by a second AI.');
  });
});
