// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3793: opposition that no listed problem carries is said wherever the part is shown or handed on.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { agendaViewOf } from './draftAgendaModel';
import { sheetRows } from './draftExport';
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
