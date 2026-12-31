// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3798: the exports, read back out of their zip.
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { documentOf, spreadsheetOf, sheetRows, EXPORT_NOTICE, SHEET_HEADER } from './draftExport';

const DRAFT: DraftTest = {
  agenda: ['P1', 'P2'],
  not_represented: ['the vendor'],
  parts: [
    {
      id: 'P1', title: 't', text: 'x', after: '', state: 'done', entry_ids: [], checked_by: 'gemini',
      problems: [
        { id: 'a', title: '=HYPERLINK("x") <b>&', quote: 'Q', what: 'W', raised_by: [], entry_ids: ['e'], fixes: [], who: { text: 'auditors' }, answer: { kind: 'kept', reply: 'My reply' } },
        { id: 'b', title: 'Set aside one', quote: 'Q', what: 'W', raised_by: [], entry_ids: ['e'], fixes: [], answer: { kind: 'not_a_problem' } },
      ],
    },
    { id: 'P2', title: 't', text: 'y', after: '', state: 'not_started', entry_ids: [] },
  ],
};
const part = async (bytes: Uint8Array, name: string) => (await JSZip.loadAsync(bytes)).file(name)!.async('string');

describe('draft export', () => {
  it('opens with the notice and what is untested, then one row per listed problem, marking the AI reading', () => {
    const rows = sheetRows(DRAFT, []);
    expect(rows.slice(0, 5).map(r => r[0])).toEqual([
      EXPORT_NOTICE, 'So far: 1 problem in 1 part. 1 part not started. AI debate; not advice.',
      "Not represented in this debate (AI's reading): the vendor.", 'Not debated yet: part 2 (not started).', '1 set aside as not a problem, not listed below.',
    ]);
    expect(rows[6]).toEqual(SHEET_HEADER);
    expect(rows).toHaveLength(8);
    expect(rows[7][4]).toBe("auditors (AI's reading)");
    expect(rows[7][5]).toBe('Reply prepared: My reply');
  });
  it('writes every cell as text, escaped, so nothing runs as a formula', async () => {
    const sheet = await part(await spreadsheetOf(DRAFT, id => id, []), 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('=HYPERLINK(&quot;x&quot;) &lt;b&gt;&amp;');
    expect(sheet).not.toContain('<f>');
  });
  it('puts the list and the sources in the document', async () => {
    const doc = await part(await documentOf(DRAFT, 'My draft', id => id, [], ['- A paper | https://example.org']), 'word/document.xml');
    for (const text of ['My draft', 'Part 1 · Problem 1 of 2', 'Reply prepared: My reply', 'Sources the debate cited', '- A paper']) expect(doc).toContain(text);
    expect(doc).not.toContain('Set aside one');
  });
});

describe('drafting notes in the exports (t/3778#11)', () => {
  const noted: DraftTest = { ...DRAFT, parts: [{ ...DRAFT.parts[0], notes: [{ by: 'skeptic', quote: 'soon', note: 'By when?', kind: 'unclear', entry_ids: [] }, { by: 'skeptic', quote: 'nobody', note: 'Who?', kind: 'nobody_named', entry_ids: [] }] }] };
  it('adds a second sheet and a document section, only when there are unclear notes', async () => {
    const sheet = await part(await spreadsheetOf(noted, () => 'Skeptic', []), 'xl/worksheets/sheet2.xml');
    for (const text of ['Wording gaps, not objections.', 'What is unclear', 'By when?', 'Skeptic']) expect(sheet).toContain(text);
    expect(sheet).not.toContain('Who?');
    expect(await part(await documentOf(noted, 'My draft', () => 'Skeptic', []), 'word/document.xml')).toContain('Noted by Skeptic.');
    expect((await JSZip.loadAsync(await spreadsheetOf(DRAFT, id => id, []))).file('xl/worksheets/sheet2.xml')).toBeNull();
  });
});

describe('who is missing (t/3778#16)', () => {
  const silent: DraftTest = { ...DRAFT, not_represented: undefined };
  const line = 'Only the Ann, Bo and Cy viewpoints read this draft. No one else is represented, including the people it affects.';
  it('says so in both exports when the draft does not, and gives way to the real line', async () => {
    expect(sheetRows(silent, ['Ann', 'Bo', 'Cy']).map(r => r[0])).toContain(line);
    expect(await part(await documentOf(silent, 'My draft', id => id, ['Ann', 'Bo', 'Cy']), 'word/document.xml')).toContain(line);
    expect(sheetRows(DRAFT, ['Ann', 'Bo', 'Cy']).map(r => r[0])).not.toContain(line);
  });
});
