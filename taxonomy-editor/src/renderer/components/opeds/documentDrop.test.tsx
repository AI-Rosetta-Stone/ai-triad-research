// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/428: drag-and-drop onto the New Op-Ed Document zone (Design t/272#2). The dragged-over state is a solid border and
// info fill; a drop runs the same pick-time checks as Choose a file via api.pickDocumentFromFile (t/966).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, renderHook, act, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ pickDocumentFromFile: vi.fn(), pickDocumentFile: vi.fn() }));
vi.mock('@bridge', () => ({ api: { pickDocumentFromFile: h.pickDocumentFromFile, pickDocumentFile: h.pickDocumentFile, documentExtractionAvailable: vi.fn().mockResolvedValue(true) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { DocumentField, useDocumentSource } from './NewOpEdSource';
import { dropRefusalLine, SCANNED_PDF_LINE } from './documentPickError';

const file = (name = 'report.pdf') => new File(['x'], name, { type: 'application/pdf' });
const filesEvent = (files: File[]) => ({ dataTransfer: { types: ['Files'], files, dropEffect: 'none' } });

function zoneOf(c: HTMLElement) { return c.querySelector('.oped-doc-zone') as HTMLElement; }
function renderField(over: Partial<React.ComponentProps<typeof DocumentField>> = {}) {
  const onDropFile = vi.fn();
  const r = render(<DocumentField docFile={null} docState="idle" docError={null} isAnonymous={false} onPick={() => {}} onRemove={() => {}} onDropFile={onDropFile} {...over} />);
  return { ...r, onDropFile };
}

describe('DocumentField drop zone (t/428)', () => {
  it('dragging a file over shows the dragged-over state; leaving clears it', () => {
    const { container } = renderField();
    const z = zoneOf(container);
    fireEvent.dragEnter(z, filesEvent([file()]));
    expect(z.classList.contains('is-dragover')).toBe(true);
    expect(z.textContent).toContain('Drop the file to read it.'); // not colour alone (Design p/25#363)
    fireEvent.dragLeave(z, { relatedTarget: document.body });
    expect(z.classList.contains('is-dragover')).toBe(false);
    expect(z.textContent).toContain('up to 10 MB');
  });

  it('a drop hands the first file to onDropFile and clears the state', () => {
    const { container, onDropFile } = renderField();
    const z = zoneOf(container);
    const a = file('a.pdf'); const b = file('b.pdf');
    fireEvent.dragOver(z, filesEvent([a, b]));
    fireEvent.drop(z, filesEvent([a, b]));
    expect(onDropFile).toHaveBeenCalledTimes(1);
    expect(onDropFile).toHaveBeenCalledWith(a);
    expect(z.classList.contains('is-dragover')).toBe(false);
  });

  it('a non-file drag (text) is ignored', () => {
    const { container } = renderField();
    const z = zoneOf(container);
    fireEvent.dragEnter(z, { dataTransfer: { types: ['text/plain'], files: [] } });
    expect(z.classList.contains('is-dragover')).toBe(false);
  });

  it('an anonymous visitor and an in-progress read take no drops', () => {
    for (const over of [{ isAnonymous: true }, { docState: 'reading' as const }]) {
      const { container, onDropFile, unmount } = renderField(over);
      const z = zoneOf(container);
      fireEvent.dragEnter(z, filesEvent([file()]));
      fireEvent.drop(z, filesEvent([file()]));
      expect(z.classList.contains('is-dragover')).toBe(false);
      expect(onDropFile).not.toHaveBeenCalled();
      unmount();
    }
  });
});

describe('useDocumentSource.dropFile (t/428)', () => {
  beforeEach(() => { h.pickDocumentFromFile.mockReset(); h.pickDocumentFile.mockReset(); });

  it('a dropped file shows the chip with its own name and word count, like Choose a file', async () => {
    h.pickDocumentFromFile.mockResolvedValue({ cancelled: false, fileName: 'report.pdf', content: 'alpha beta gamma', format: 'pdf', wordCount: 3 });
    const { result } = renderHook(() => useDocumentSource());
    await act(async () => { await result.current.dropFile(file('report.pdf')); });
    expect(h.pickDocumentFromFile).toHaveBeenCalledTimes(1);
    expect(result.current.docFile).toEqual({ name: 'report.pdf', text: 'alpha beta gamma', words: 3 });
    expect(result.current.docState).toBe('ready');
  });

  it.each([
    ['unsupported-type', "This file isn't a supported file type. Choose a PDF, Word (.docx), text or Markdown file."],
    ['too-large', 'This file is over the 10 MB limit. Choose a smaller file.'],
    ['not-a-file', 'Drop a single file, not a folder.'],
    ['no-path', "Couldn't read the dropped file. Use Choose a file instead."],
    ['unreadable', SCANNED_PDF_LINE],
  ])('a refusal (%s) shows its plain line and no chip', async (reason, line) => {
    h.pickDocumentFromFile.mockResolvedValue({ cancelled: true, reason });
    const { result } = renderHook(() => useDocumentSource());
    await act(async () => { await result.current.dropFile(file()); });
    expect(result.current.docFile).toBeNull();
    expect(result.current.docState).toBe('error');
    expect(result.current.docError).toBe(line);
    expect(dropRefusalLine(reason)).toBe(line);
  });

  it('a file with no readable text is the same error as Choose a file', async () => {
    h.pickDocumentFromFile.mockResolvedValue({ cancelled: false, fileName: 'empty.txt', content: '   ', wordCount: 0 });
    const { result } = renderHook(() => useDocumentSource());
    await act(async () => { await result.current.dropFile(file('empty.txt')); });
    expect(result.current.docState).toBe('error');
    expect(result.current.docError).toBe('This file has no readable text.');
  });

  it('a thrown extraction failure shows a plain line, never the raw error text', async () => {
    h.pickDocumentFromFile.mockRejectedValue(new Error("Error invoking remote method 'pick-document-by-path': ActionableError: Goal: x\nProblem: C:\\Users\\someone\\secret.pdf is password-protected"));
    const { result } = renderHook(() => useDocumentSource());
    await act(async () => { await result.current.dropFile(file()); });
    await waitFor(() => expect(result.current.docState).toBe('error'));
    expect(result.current.docError).toBe('This file is password-protected. Remove the password, then choose it again.');
    expect(result.current.docError).not.toMatch(/Users|Goal/);
  });

  it('Choose a file still works through the same path', async () => {
    h.pickDocumentFile.mockResolvedValue({ cancelled: false, filePath: 'C:\\Users\\someone\\Documents\\notes.md', content: 'one two' });
    const { result } = renderHook(() => useDocumentSource());
    await act(async () => { await result.current.pick(); });
    expect(result.current.docFile).toEqual({ name: 'notes.md', text: 'one two', words: 2 });
  });
});
