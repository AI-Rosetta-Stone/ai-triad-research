// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2595 (t/2594, docs/ux/debate-report-calmer.md §4): each Report section is a row you can open. The row is a real button across the header line
// (chevron, name, count, a one-line teaser that is hidden under 640px) over the section's existing body. A closed body stays in the page with `hidden`
// (so links and the outline still find their targets) and is shown again by the row, by a jump to it (outline rail, chip, deep link) or by a find.
// The teaser is drawn from `data-teaser` by CSS: it is the first item's own text, so as real text it would be a second copy of that item on the page (find counts, a screen reader).

import { createContext, useContext, useEffect, useId, useRef } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import './ReportSection.css';

export type ReportSectionKey = 'disputes' | 'common-ground' | 'strongest-arguments' | 'why' | 'cruxes' | 'open-questions' | 'next-moves';

export const REPORT_SECTION_LABEL: Record<ReportSectionKey, string> = {
  disputes: 'What is disputed', 'common-ground': 'Common ground', 'strongest-arguments': 'Strongest arguments', why: 'Why',
  cruxes: 'Cruxes', 'open-questions': 'Open questions', 'next-moves': 'Next moves',
};

/** The event an outline jump sends to a section row's heading so the section opens before the scroll (the row listens for it). */
export const OPEN_SECTION_EVENT = 'report-open-section';

/** Open at the start: What is disputed and Strongest arguments on a desktop; only What is disputed on a phone (spec §4). */
export function defaultOpenSections(phone: boolean): Set<ReportSectionKey> {
  return new Set<ReportSectionKey>(phone ? ['disputes'] : ['disputes', 'strongest-arguments']);
}

export interface ReportSectionsApi {
  isOpen: (k: ReportSectionKey) => boolean;
  toggle: (k: ReportSectionKey) => void;
  open: (k: ReportSectionKey) => void;
}

/** Without a provider every section is open, so a section rendered on its own (a test, an export) shows its body. */
export const ReportSectionsContext = createContext<ReportSectionsApi>({ isOpen: () => true, toggle: () => {}, open: () => {} });

/** The outline rail's (and any jump's) way to open the section whose row is `anchor`: a no-op for any other element. */
export function openSectionAt(anchor: HTMLElement | null): void {
  if (anchor instanceof HTMLElement && anchor.hasAttribute('data-syn-heading')) anchor.dispatchEvent(new CustomEvent(OPEN_SECTION_EVENT));
}

export function ReportSection({ k, count, teaser, children }: { k: ReportSectionKey; count: number | null; teaser: string | null; children: React.ReactNode }) {
  const api = useContext(ReportSectionsContext);
  const bodyId = useId();
  const rowRef = useRef<HTMLButtonElement>(null);
  const open = api.isOpen(k);
  const { open: openIt } = api;
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return undefined;
    const on = () => openIt(k);
    row.addEventListener(OPEN_SECTION_EVENT, on);
    return () => row.removeEventListener(OPEN_SECTION_EVENT, on);
  }, [k, openIt]);
  return (
    <div className="rs-section" data-syn-section-row={k}>
      <button ref={rowRef} type="button" className="rs-row" data-syn-heading={k} aria-expanded={open} aria-controls={bodyId} onClick={() => api.toggle(k)}>
        {open ? <ChevronDown size={16} aria-hidden="true" className="rs-chevron" /> : <ChevronRight size={16} aria-hidden="true" className="rs-chevron" />}
        <span className="rs-name">{REPORT_SECTION_LABEL[k]}</span>
        {count !== null && <span className="rs-count">{count}</span>}
        {teaser && <span className="rs-teaser" aria-hidden="true" data-teaser={teaser} />}
      </button>
      <div id={bodyId} className="rs-body" hidden={!open}>{children}</div>
    </div>
  );
}

/** One text button above the section list: `Expand all` while any section is closed, `Collapse all` when all are open. It acts on sections only. */
export function ExpandAllSections({ keys }: { keys: readonly ReportSectionKey[] }) {
  const api = useContext(ReportSectionsContext);
  if (keys.length === 0) return null;
  const allOpen = keys.every(k => api.isOpen(k));
  return (
    <div className="rs-expand-all">
      <button type="button" className="rs-expand-btn" onClick={() => keys.forEach(k => { if (api.isOpen(k) === allOpen) api.toggle(k); })}>
        {allOpen ? 'Collapse all' : 'Expand all'}
      </button>
    </div>
  );
}
