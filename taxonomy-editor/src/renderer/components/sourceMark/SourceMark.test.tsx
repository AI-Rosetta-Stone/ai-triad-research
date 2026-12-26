// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ read: undefined as undefined | (() => Promise<unknown>), record: vi.fn() }));
vi.mock('@bridge', () => ({ api: { get getSourceMarks() { return h.read; } } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));

import { SourceNotice, SourceRowMark, NO_SOURCE_SENTENCE, CITED_LABEL, CITED_ORIGIN_SENTENCE, UNCHECKED_SENTENCE, citedSentence } from './SourceMark';
import { resetSourceMarksForTests } from './useSourceMarks';

const show = () => render(<><SourceRowMark nodeId="acc-beliefs-001" /><SourceRowMark nodeId="acc-beliefs-002" /><SourceNotice nodeId="acc-beliefs-001" /></>);
const marks = async () => ({ status: 'marks', noSourceNodeIds: ['acc-beliefs-001'] });

describe('the No source mark (t/3155)', () => {
  beforeEach(() => { resetSourceMarksForTests(); h.record.mockReset(); vi.unstubAllEnvs(); });

  it('marks the listed node only, and explains it in the detail', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    h.read = marks;
    const { container } = show();
    await waitFor(() => expect(screen.getByText(NO_SOURCE_SENTENCE, { exact: false })).toBeInTheDocument());
    expect(screen.getAllByRole('img', { name: 'No source' })).toHaveLength(2); // the row and the notice
    expect(container.querySelectorAll('.source-glyph--none')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'What this mark means' })).toHaveAttribute('href', '/share/source-mark');
  });

  it('on the desktop, draws a cited node with its own glyph and notice, and unfolds the explanation in place (t/3196)', async () => {
    h.read = async () => ({ status: 'marks', noSourceNodeIds: ['acc-beliefs-002'], citedDocumentCounts: { 'acc-beliefs-001': 2 } });
    const { container } = show();
    await waitFor(() => expect(screen.getByText(citedSentence(2))).toBeInTheDocument());
    expect(screen.getAllByRole('img', { name: CITED_LABEL })).toHaveLength(2); // the row and the notice
    expect(screen.getAllByRole('img', { name: 'No source' }).length).toBeGreaterThan(0);
    expect(screen.getByText(CITED_ORIGIN_SENTENCE, { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'What this mark means' })).not.toBeInTheDocument();
    expect(container.querySelector('details summary')?.textContent).toBe('What this mark means');
  });

  it('says how many debates used a node with no source (t/3305)', async () => {
    h.read = marks;
    render(<SourceNotice nodeId="acc-beliefs-001" debateRefs={['d1', 'd2']} />);
    expect(await screen.findByText('Debates have used this node 2 times.')).toBeInTheDocument();
  });

  it('counts one document in the singular', () => {
    expect(citedSentence(1)).toBe('This node cites 1 document. No summary links it to a passage in it yet.');
  });

  it.each([['the setting is off', async () => ({ status: 'off' })], ['the app cannot read marks', undefined]])('draws nothing when %s', async (_name, read) => {
    h.read = read;
    const { container } = show();
    await Promise.resolve();
    expect(container.textContent).toBe('');
    expect(h.record).not.toHaveBeenCalled();
  });

  it.each([['the index cannot tell', async () => ({ status: 'cannot-tell' })], ['the request fails', async () => { throw new Error('HTTP 500'); }]])(
    'says sources could not be checked, with one WARN, when %s', async (_name, read) => {
      h.read = read;
      show();
      await waitFor(() => expect(screen.getByText(UNCHECKED_SENTENCE, { exact: false })).toBeInTheDocument());
      expect(screen.queryByRole('img', { name: 'No source' })).not.toBeInTheDocument();
      expect(h.record).toHaveBeenCalledTimes(1);
      expect(h.record.mock.calls[0][0].level).toBe('warn');
    });
});
