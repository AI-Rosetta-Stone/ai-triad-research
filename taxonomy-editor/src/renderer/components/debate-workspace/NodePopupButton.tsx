// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1327 (Design, p/14#307): a taxonomy-id chip in the How/Plan views is a button that opens the same node popup as the
// Why view (WhyNodePopover, t/1308) instead of rendering the node's detail inline, so the layout never shifts.
// Name: "Belief saf-beliefs-111: <title>, show details". One popup per button; opening another closes this one (an
// outside press closes the open popup, see WhyNodePopover).

import { useCallback, useRef, useState } from 'react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { WhyNodePopover } from './WhyNodePopover';
import { whyNodeCardModel } from './whyNodeCard';

export function NodePopupButton({ nodeId, className, title }: { nodeId: string; className: string; title?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const lookupPinnedData = useTaxonomyStore(s => s.lookupPinnedData);
  const model = whyNodeCardModel(nodeId, lookupPinnedData(nodeId));
  const close = useCallback(() => setOpen(false), []);
  const label = `${model.category && !model.missing ? `${model.category} ` : ''}${nodeId}${model.missing ? '' : `: ${model.title}`}, show details`;
  return (
    <>
      <button ref={ref} type="button" className={className} title={title} aria-haspopup="dialog" aria-expanded={open} aria-label={label} onClick={() => setOpen(o => !o)}>
        {nodeId}
      </button>
      {open && ref.current && <WhyNodePopover nodeId={nodeId} anchor={ref.current} onClose={close} />}
    </>
  );
}
