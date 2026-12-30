// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §1, §5): the Report's sections in page order, each omitted when it has nothing: Conclusions, Disputes, then the former
// tabs (Common ground, Strongest arguments, Why, Cruxes, Open questions, Not raised, Next moves). The outline lists exactly these; their headings are the scroll targets.

import type { SynthesisView } from '@lib/debate/synthesisView';
import type { WhyState } from './whyGrounding';

export interface ReportSection {
  /** The heading's `data-syn-heading` value. */
  key: string;
  label: string;
  /** The count the page shows beside the heading; null when it shows none. */
  count: number | null;
}

export function reportSections(view: SynthesisView, why: WhyState, notRaisedCount = 0): ReportSection[] {
  const bl = view.bottomLine;
  const agreements = view.agreements.items.length;
  const navCount = view.nav.find(n => n.key === 'strongest-arguments')?.count ?? null;
  // [shown?, section] in page order; a section that is not shown is left out.
  const candidates: [boolean, ReportSection][] = [
    [!!(bl.paragraph || view.strip) || bl.settleByLayer.length > 0, { key: 'conclusions', label: 'At a glance', count: null }],
    [view.disputes.length > 0, { key: 'disputes', label: 'Disputes', count: view.disputes.length }],
    [agreements > 0 || view.agreements.unreadable, { key: 'common-ground', label: 'Common ground', count: agreements || null }],
    [view.strongestArguments.length > 0, { key: 'strongest-arguments', label: 'Strongest arguments', count: navCount }],
    [why.status === 'loading' || (why.status === 'ready' && why.camps.length > 0), { key: 'why', label: 'Why', count: why.status === 'ready' ? why.total : null }],
    [view.cruxes.length > 0, { key: 'cruxes', label: 'Cruxes', count: view.cruxes.length }],
    [view.openQuestions.length > 0, { key: 'open-questions', label: 'Open questions', count: view.openQuestions.length }],
    [notRaisedCount > 0, { key: 'not-raised', label: 'Not raised', count: notRaisedCount }],
    [view.nextMoves.length > 0, { key: 'next-moves', label: 'Next moves', count: view.nextMoves.length }],
  ];
  return candidates.filter(([shown]) => shown).map(([, section]) => section);
}
