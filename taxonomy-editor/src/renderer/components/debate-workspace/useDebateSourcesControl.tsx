// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2): the debate-level Sources control. From 640 px it is a header button; below 640 it is an item in More with the
// count in its label. Both open the same panel. The audience rule (§3) hides camps in the panel for general_public.

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useMinWidth } from './useMinWidth';
import { DebateSourcesPanel, SourcesButton, NO_SOURCES_REASON } from './DebateSourcesPanel';
import { sourcesOfDebate } from './debateSources';
import type { MoreMenuItem } from './DebateMoreMenu';

type DebateArg = Parameters<typeof sourcesOfDebate>[0] & { audience?: string };

export const SOURCES_BUTTON_FROM = 640;

export function useDebateSourcesControl(debate: DebateArg): { button: ReactNode; moreItem: MoreMenuItem | null; panel: ReactNode } {
  const wide = useMinWidth(SOURCES_BUTTON_FROM);
  const [open, setOpen] = useState(false);
  const sources = useMemo(() => sourcesOfDebate(debate), [debate?.transcript, debate?.diagnostics, debate?.doc_meta]);
  const count = sources.cited.length;
  const show = useCallback(() => { if (count > 0) setOpen(true); }, [count]);
  const close = useCallback(() => setOpen(false), []);
  const hasEvidence = sources.offeredTotal > 0 || count > 0;
  if (!hasEvidence) return { button: null, moreItem: null, panel: null };
  const panel = open ? <DebateSourcesPanel sources={sources} showCamps={debate?.audience !== 'general_public'} onClose={close} /> : null;
  if (wide) return { button: <SourcesButton count={count} expanded={open} onOpen={show} />, moreItem: null, panel };
  return {
    button: null, panel,
    moreItem: { key: 'sources', label: `Sources (${count})`, title: count === 0 ? NO_SOURCES_REASON : 'Sources cited in this debate', ariaDisabled: count === 0, reason: count === 0 ? NO_SOURCES_REASON : undefined, onSelect: show },
  };
}

/** The Sources item goes after Find in debate (else after Diagnostics), above the Export group. Unchanged when there is no item. */
export function withSourcesItem(items: MoreMenuItem[], item: MoreMenuItem | null): MoreMenuItem[] {
  if (!item) return items;
  const at = Math.max(items.findIndex(i => i.key === 'find'), items.findIndex(i => i.key === 'diagnostics'));
  return [...items.slice(0, at + 1), item, ...items.slice(at + 1)];
}
