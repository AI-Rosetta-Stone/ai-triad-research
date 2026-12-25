// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The remark pipeline for debate prose, in one place so StatementCard.tsx and SynthesisSections.tsx share it without a circular import
// (t/1776), plus the glossary marks (t/1532) for every markdown prose surface (t/1823, docs/ux/debate-term-marks-everywhere.md §4).

import { useMemo } from 'react';
import type { Pluggable } from 'unified';
import remarkGfm from 'remark-gfm';
import { useColorizePovPlugin } from '../../utils/colorizePovPlugin';
import { remarkLinkifyRefs } from '../shared/refLinkifyPlugin';
import { useTopic } from '../../topic/TopicProvider';
import { useGlossary } from './glossary/GlossaryContext';
import { remarkGlossary } from './glossary/remarkGlossary';

/** GFM + the topic's camp colouring + ID-token ref links (t/1776, t/2838). */
export function useDebateBaseRemarkPlugins(): Pluggable[] {
  const colorize = useColorizePovPlugin();
  const topic = useTopic();
  return useMemo(() => [remarkGfm, colorize, [remarkLinkifyRefs, { topic }] as Pluggable], [colorize, topic]);
}

/** The debate pipeline plus the glossary marks when the debate has terms. Pair it with a `span` component that turns a glossary match
 *  into the term mark (StatementCard's RefLinkSpan). */
export function useDebateRemarkPlugins(): Pluggable[] {
  const base = useDebateBaseRemarkPlugins();
  const glossary = useGlossary();
  return useMemo(
    () => (glossary && (glossary.entries.length || glossary.entityRows.size || glossary.orgRows?.size)
      ? [...base, [remarkGlossary, { entries: glossary.entries, markMatches: glossary.markMatches }]] as Pluggable[]
      : base),
    [base, glossary],
  );
}
