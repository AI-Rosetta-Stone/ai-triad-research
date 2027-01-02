// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3798 (spec 4.2, mock-up 2-table-export): the problems as a spreadsheet (one row per problem) or a document (the same list with the author's
// text, the replies and the sources). Both start with who is not represented and what was not debated, and keep the "AI's reading" marks.

import JSZip from 'jszip';
import type { DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { NOTES_HEADER, NOTES_LINE, noteRowsOf, onlyViewpointsLine, problemsViewOf, untestedLinesOf, type ProblemEntry, partWarnings } from './draftProblemsModel';

export const EXPORT_NOTICE = 'The debaters are AI. This is not advice or reporting.';

/** Text made safe for XML; characters XML 1.0 cannot hold are dropped. */
const xml = (s: string): string => s
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

type CampLabel = (id: string) => string;

const answerText = (p: DraftProblem): string =>
  !p.answer ? 'Not answered yet' : p.answer.kind !== 'changed' ? `Reply prepared: ${p.answer.reply ?? ''}` : p.answer.text === undefined ? 'Passage rewritten' : `Change the text: ${p.answer.text}`;

const reading = (v: { text: string; edited?: true } | undefined): string => (!v ? '' : v.edited ? v.text : `${v.text} (AI's reading)`);

/** The lines both files open with. */
function leadLines(draft: DraftTest, viewpoints: readonly string[], campLabel: CampLabel): string[] {
  const view = problemsViewOf(draft);
  const lead = untestedLinesOf(draft);
  return [
    EXPORT_NOTICE,
    view.summary,
    lead.notRepresented ? `Not represented in this debate (AI's reading): ${lead.notRepresented}` : onlyViewpointsLine(viewpoints),
    lead.notDebated ? `Not debated yet: ${lead.notDebated}` : '',
    ...partWarnings(draft, view.open, campLabel, 'it'),
    view.setAside.length > 0 ? `${view.setAside.length} set aside as not a problem, not listed below.` : '',
  ].filter(Boolean);
}

export const SHEET_HEADER = ['Part', 'Problem', 'Your text', 'What is wrong', 'Who might raise it', 'Answer', 'Priority', 'Owner'];

export function sheetRows(draft: DraftTest, viewpoints: readonly string[], campLabel: CampLabel = id => id): string[][] {
  const rows = problemsViewOf(draft).open.map(({ partNumber, problem: p }) =>
    [String(partNumber), p.from_wording ? `${p.title} (found in the wording)` : p.title, p.quote, p.what, reading(p.who), answerText(p), p.priority ?? '', p.owner ?? '']);
  return [...leadLines(draft, viewpoints, campLabel).map(l => [l]), [], SHEET_HEADER, ...rows];
}

const OOXML = 'application/vnd.openxmlformats-officedocument';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const rels = (...links: [type: string, target: string][]): string => `${DECL}<Relationships xmlns="${RELS_NS}">${links.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE_REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const types = (parts: [string, string][]): string => `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
  + `${parts.map(([name, type]) => `<Override PartName="${name}" ContentType="${OOXML}.${type}+xml"/>`).join('')}</Types>`;

/** The second sheet; none when there are no notes. */
function noteSheet(draft: DraftTest, campLabel: CampLabel): string[][] {
  const rows = noteRowsOf(draft, campLabel);
  return rows.length === 0 ? [] : [[NOTES_LINE], [], NOTES_HEADER, ...rows];
}

/** Every cell is an inline string, so nothing the author or a model wrote can run as a formula. */
export async function spreadsheetOf(draft: DraftTest, campLabel: CampLabel, viewpoints: readonly string[]): Promise<Uint8Array> {
  const cell = (v: string) => `<c t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const notes = noteSheet(draft, campLabel);
  const sheets = [{ name: 'Problems', rows: sheetRows(draft, viewpoints, campLabel) }, ...(notes.length > 0 ? [{ name: 'Drafting notes', rows: notes }] : [])];
  const zip = new JSZip();
  zip.file('[Content_Types].xml', types([['/xl/workbook.xml', 'spreadsheetml.sheet.main'], ...sheets.map((_, i): [string, string] => [`/xl/worksheets/sheet${i + 1}.xml`, 'spreadsheetml.worksheet'])]));
  zip.file('_rels/.rels', rels(['officeDocument', 'xl/workbook.xml']));
  zip.file('xl/workbook.xml', `${DECL}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${OFFICE_REL}"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', rels(...sheets.map((_, i): [string, string] => ['worksheet', `worksheets/sheet${i + 1}.xml`])));
  sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, `${DECL}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${s.rows.map(r => `<row>${r.map(cell).join('')}</row>`).join('')}</sheetData></worksheet>`));
  return zip.generateAsync({ type: 'uint8array' });
}

export interface DocLine { text: string; bold?: boolean }

function problemLines({ partNumber, number, of, problem: p }: ProblemEntry): DocLine[] {
  const unanswered = p.answer?.kind === 'kept' && p.reply_draft ? `What the AI's draft reply did not answer: ${p.reply_draft.does_not_answer}` : '';
  return [
    { text: `Part ${partNumber} · Problem ${number} of ${of}: ${p.title}`, bold: true },
    ...[`Your text: "${p.quote}"`, p.what, p.who ? `Who might raise it: ${reading(p.who)}` : '', answerText(p), unanswered,
      p.priority ? `Priority: ${p.priority}` : '', p.owner ? `Owner: ${p.owner}` : ''].filter(Boolean).map(text => ({ text })),
  ];
}

function noteLines(draft: DraftTest, campLabel: CampLabel): DocLine[] {
  const rows = noteRowsOf(draft, campLabel);
  return rows.length === 0 ? [] : [{ text: 'Drafting notes', bold: true }, { text: NOTES_LINE }, ...rows.map(([n, quote, unclear, by]) => ({ text: `Part ${n} · "${quote}": ${unclear} Noted by ${by}.` }))];
}

export function documentLines(draft: DraftTest, title: string, campLabel: CampLabel, viewpoints: readonly string[], sources: readonly string[]): DocLine[] {
  return [
    { text: title, bold: true },
    ...leadLines(draft, viewpoints, campLabel).map(text => ({ text })),
    ...problemsViewOf(draft).open.flatMap(problemLines),
    ...noteLines(draft, campLabel),
    ...(sources.length > 0 ? [{ text: 'Sources the debate cited', bold: true }, ...sources.map(text => ({ text }))] : []),
  ];
}

export async function documentOf(draft: DraftTest, title: string, campLabel: CampLabel, viewpoints: readonly string[], sources: readonly string[] = []): Promise<Uint8Array> {
  const paragraph = ({ text, bold }: DocLine) => `<w:p><w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r></w:p>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', types([['/word/document.xml', 'wordprocessingml.document.main']]));
  zip.file('_rels/.rels', rels(['officeDocument', 'word/document.xml']));
  zip.file('word/document.xml', `${DECL}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${documentLines(draft, title, campLabel, viewpoints, sources).map(paragraph).join('')}</w:body></w:document>`);
  return zip.generateAsync({ type: 'uint8array' });
}

export function saveFile(bytes: Uint8Array, name: string, kind: 'sheet' | 'document'): void {
  const type = `${OOXML}.${kind === 'sheet' ? 'spreadsheetml.sheet' : 'wordprocessingml.document'}`;
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
