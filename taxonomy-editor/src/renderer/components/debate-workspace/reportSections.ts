// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §1, §5): the Report's sections in page order, each omitted when it has nothing: Conclusions, Disputes, then the former
// tabs (Common ground, Strongest arguments, Why, Cruxes, Open questions, Next moves). The outline lists exactly these; their headings are the scroll targets.

import type { SynthesisView } from '@lib/debate/synthesisView';
import type { WhyState } from './whyGrounding';

export interface ReportSection {
  /** The heading's `data-syn-heading` value. */
  key: string;
  label: string;
  /** The count the page shows beside the heading; null when it shows none. */
  count: number | null;
}

export function reportSections(view: SynthesisView, why: WhyState): ReportSection[] {
  const bl = view.bottomLine;
  const out: ReportSection[] = [];
  if (bl.paragraph || view.strip || bl.settleByLayer.length > 0) out.push({ key: 'conclusions', label: 'Conclusions', count: null });
  if (view.disputes.length > 0) out.push({ key: 'disputes', label: 'Disputes', count: view.disputes.length });
  const agreements = view.agreements.items.length;
  if (agreements > 0 || view.agreements.unreadable) out.push({ key: 'common-ground', label: 'Common ground', count: agreements || null });
  if (view.strongestArguments.length > 0) out.push({ key: 'strongest-arguments', label: 'Strongest arguments', count: view.nav.find(n => n.key === 'strongest-arguments')?.count ?? null });
  if (why.status === 'loading' || (why.status === 'ready' && why.camps.length > 0)) out.push({ key: 'why', label: 'Why', count: why.status === 'ready' ? why.total : null });
  if (view.cruxes.length > 0) out.push({ key: 'cruxes', label: 'Cruxes', count: view.cruxes.length });
  if (view.openQuestions.length > 0) out.push({ key: 'open-questions', label: 'Open questions', count: view.openQuestions.length });
  if (view.nextMoves.length > 0) out.push({ key: 'next-moves', label: 'Next moves', count: view.nextMoves.length });
  return out;
}
