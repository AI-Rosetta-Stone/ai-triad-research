// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2614: the claim model and the remark plugin list a statement card renders with. Off (no model, the card's own plugins) unless the view's Show claims toggle is on
// and the card shows text; the tint applies only where the text shown is the statement itself (not the Brief, a concluding or structured body, or a find).

import { useContext, useMemo } from 'react';
import type { Pluggable } from 'unified';
import { buildClaimModel, claimTextsOf, remarkClaimSentences, type ClaimModel } from './claimHighlight';
import { claimsViewOfTier, useShowClaims } from './claimsToggle';
import { ViewTierContext } from './viewTier';

export function useClaimHighlight({ metadata, entryType, content, displayContent, structured, textMode, substantive, mdSource, findQuery, remarkPlugins }: {
  metadata: unknown; entryType: string; content: string; displayContent: string; structured: boolean; textMode: boolean; substantive: boolean;
  mdSource: string; findQuery: string | undefined | null; remarkPlugins: Pluggable[];
}): { claimModel: ClaimModel | null; bodyPlugins: Pluggable[] } {
  const show = useShowClaims(claimsViewOfTier(useContext(ViewTierContext))) && substantive && textMode;
  const texts = useMemo(() => claimTextsOf(metadata as Record<string, unknown> | undefined), [metadata]);
  const located = displayContent === content && !structured && entryType !== 'concluding';
  const claimModel = useMemo(() => (show ? buildClaimModel(mdSource, texts, located) : null), [show, mdSource, texts, located]);
  const spans = !findQuery && claimModel ? claimModel.spans : null;
  const bodyPlugins = useMemo<Pluggable[]>(() => (spans && spans.length > 0 ? [[remarkClaimSentences, { spans }] as Pluggable, ...remarkPlugins] : remarkPlugins), [spans, remarkPlugins]);
  return { claimModel, bodyPlugins };
}
