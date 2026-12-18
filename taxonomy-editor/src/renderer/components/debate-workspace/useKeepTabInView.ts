// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2616: a camp tab strip that scrolls (under 360px) keeps the selected tab in view.
import { useEffect } from 'react';

export function useKeepTabInView(baseId: string, selected: { camp: { id: string } } | undefined): void {
  const id = selected?.camp.id;
  useEffect(() => { document.getElementById(`${baseId}-tab-${id}`)?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }); }, [baseId, id]);
}
