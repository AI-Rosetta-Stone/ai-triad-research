// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The remark pipeline for debate prose, in one place so StatementCard.tsx and SynthesisSections.tsx share it without a circular import
// (t/1776), plus the glossary marks (t/1532) for every markdown prose surface (t/1823, docs/ux/debate-term-marks-everywhere.md §4).

import { useMemo } from 'react';
import type { Pluggable } from 'unified';
import remarkGfm from 'remark-gfm';
import { remarkColorizePov } from '../../utils/colorizePovPlugin';
import { remarkLinkifyRefs } from '../shared/refLinkifyPlugin';
import { useGlossary } from './glossary/GlossaryContext';
import { remarkGlossary } from './glossary/remarkGlossary';

/** GFM + POV colorization + ID-token ref links (t/1776). */
export const DEBATE_REMARK_PLUGINS: Pluggable[] = [remarkGfm, remarkColorizePov, remarkLinkifyRefs];

/** The debate pipeline plus the glossary marks when the debate has terms. Pair it with a `span` component that turns a glossary match
 *  into the term mark (StatementCard's RefLinkSpan). */
export function useDebateRemarkPlugins(): Pluggable[] {
  const glossary = useGlossary();
  return useMemo(
    () => (glossary && (glossary.entries.length || glossary.entityRows.size || glossary.orgRows?.size)
      ? [...DEBATE_REMARK_PLUGINS, [remarkGlossary, { entries: glossary.entries, markMatches: glossary.markMatches }]] as Pluggable[]
      : DEBATE_REMARK_PLUGINS),
    [glossary],
  );
}
