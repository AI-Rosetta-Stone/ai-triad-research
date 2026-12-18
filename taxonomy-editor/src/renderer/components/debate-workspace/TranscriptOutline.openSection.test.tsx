// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2595 (Quality p/57#1036, mutants 1 and 2): a jump from the outline opens the Report section it targets, through BOTH paths: a rail click (ItemList onPick) and a breadcrumb
// crumb (goTo, published to the sub-crumb bar). Both must send the open event to the section row before they scroll.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { SubCrumb } from '../../navigation/subCrumbs';
import { TranscriptOutline } from './TranscriptOutline';
import { OPEN_SECTION_EVENT } from './ReportSection';
import { scrollWithin } from '../../utils/scrollWithin';

const crumbs = vi.hoisted(() => ({ latest: null as SubCrumb[] | null }));
vi.mock('../../navigation/subCrumbs', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../navigation/subCrumbs')>()), useSubCrumbs: (c: SubCrumb[] | null) => { crumbs.latest = c; } }));
vi.mock('../../utils/scrollWithin', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../utils/scrollWithin')>()), scrollWithin: vi.fn() }));

afterEach(() => { cleanup(); document.body.innerHTML = ''; vi.mocked(scrollWithin).mockClear(); crumbs.latest = null; });

const SECTIONS = [{ key: 'disputes', label: 'Disputes', count: 2 }, { key: 'cruxes', label: 'Cruxes', count: 5 }];
/** A section row as the panel draws it: a button with the section's data-syn-heading, listening for the open event. */
function sectionRow(key: string): { row: HTMLButtonElement; opened: ReturnType<typeof vi.fn> } {
  const row = document.createElement('button');
  row.setAttribute('data-syn-heading', key);
  const opened = vi.fn(() => { expect(vi.mocked(scrollWithin)).not.toHaveBeenCalledWith(row, expect.anything()); }); // it opens BEFORE the scroll
  row.addEventListener(OPEN_SECTION_EVENT, opened);
  document.body.appendChild(row);
  return { row, opened };
}
const mount = () => render(<TranscriptOutline transcript={[]} view="report" reportSections={SECTIONS} reportState={{ available: true, hint: '' }} />);

describe('an outline jump opens the section row it targets', () => {
  it('a rail click on a section sends the open event to that row, then scrolls to it', () => {
    const { row, opened } = sectionRow('cruxes');
    const other = sectionRow('disputes');
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Cruxes (5)' }));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(other.opened).not.toHaveBeenCalled();
    expect(scrollWithin).toHaveBeenCalledWith(row, { block: 'start' });
  });

  it('a breadcrumb crumb (goTo) sends the open event to the row of the current section, then scrolls', () => {
    const { row, opened } = sectionRow('disputes');
    mount();
    const section = (crumbs.latest ?? []).find(c => c.key.startsWith('section-'));
    expect(section?.onSelect).toBeTruthy();
    section!.onSelect!();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(scrollWithin).toHaveBeenCalledWith(row, { block: 'start' });
  });

  it('a jump to an element that is not a section row sends no event (a transcript entry)', () => {
    const el = document.createElement('div');
    const spy = vi.fn();
    el.addEventListener(OPEN_SECTION_EVENT, spy);
    el.id = 'debate-entry-d1';
    document.body.appendChild(el);
    render(<TranscriptOutline transcript={[{ id: 'd1', type: 'statement', speaker: 'accelerationist' }]} view="transcript" />);
    fireEvent.click(screen.getByText('Round 1'));
    expect(spy).not.toHaveBeenCalled();
  });
});
