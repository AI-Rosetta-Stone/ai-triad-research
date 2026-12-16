// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2253: a stored round title follows the round number in the outline; a round without one shows just its number; titles are plain text.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { TranscriptOutline, type OutlineTranscriptEntry } from './TranscriptOutline';
import { roundTitleMap } from './roundTitleMap';

vi.mock('../../utils/scrollWithin', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/scrollWithin')>()), scrollWithin: vi.fn() }));
vi.mock('../../navigation/navNotice', () => ({ postNavNotice: vi.fn() }));

afterEach(cleanup);

const e = (id: string, type: string, speaker?: string): OutlineTranscriptEntry => ({ id, type, speaker });
// Two rounds: d1 d2 d3 | d4 (a repeat of acc starts round 2).
const transcript = [e('o1', 'opening', 'acc'), e('d1', 'statement', 'acc'), e('d2', 'statement', 'saf'), e('d3', 'statement', 'skp'), e('d4', 'statement', 'acc')];
const items = () => [...document.querySelectorAll('.transcript-outline-list button')].map(b => b.textContent);

describe('round titles in the outline (t/2253)', () => {
  it('appends the stored title to the round number, keyed by the round\'s first entry', () => {
    const titles = roundTitleMap({ items: [{ entry_id: 'd1', title: 'Ledger of delays' }, { entry_id: 'd4', title: 'An outside body' }] });
    render(<TranscriptOutline transcript={transcript} view="brief" roundTitles={titles} />);
    expect(items()).toEqual(['Opening statement', 'Cross examination', 'Round 1: Ledger of delays', 'Round 2: An outside body']);
  });

  it('a round without a title shows just its number; a title keyed to a non-first entry is ignored', () => {
    const titles = roundTitleMap({ items: [{ entry_id: 'd2', title: 'Wrong key' }, { entry_id: 'd4', title: 'Only round two' }] });
    render(<TranscriptOutline transcript={transcript} view="brief" roundTitles={titles} />);
    expect(items()).toEqual(['Opening statement', 'Cross examination', 'Round 1', 'Round 2: Only round two']);
  });

  it('renders a title as text, never as markup', () => {
    const titles = roundTitleMap({ items: [{ entry_id: 'd1', title: '<img src=x onerror=alert(1)>' }] });
    render(<TranscriptOutline transcript={transcript} view="brief" roundTitles={titles} />);
    expect(document.querySelector('.transcript-outline-list img')).toBeNull();
    expect(items()[2]).toBe('Round 1: <img src=x onerror=alert(1)>');
  });

  it('without titles the outline is unchanged', () => {
    render(<TranscriptOutline transcript={transcript} view="brief" />);
    expect(items()).toEqual(['Opening statement', 'Cross examination', 'Round 1', 'Round 2']);
  });
});
