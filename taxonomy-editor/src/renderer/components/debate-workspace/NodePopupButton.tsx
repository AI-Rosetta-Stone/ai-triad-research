// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1327 (Design, p/14#307): a taxonomy-id chip in the How/Plan views is a button that opens the same node popup as the
// Why view (WhyNodePopover, t/1308) instead of rendering the node's detail inline, so the layout never shifts.
// t/2474 (Design t/2449#2): the button reads the node's LABEL, not its id; the id is the tooltip and the first line of the popup (its code). A node with no
// label shows the id plus a visible "unknown node". Name: "Open node: <label> (<id>)". One popup per button; opening another closes this one (an
// outside press closes the open popup, see WhyNodePopover).

import { useCallback, useRef, useState } from 'react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { WhyNodePopover } from './WhyNodePopover';
import { whyNodeCardModel } from './whyNodeCard';
import { useTopic } from '../../topic/TopicProvider';

/** `detailed` (t/3996): the id as text before the name, then the kind, on the screens a researcher cites from. */
export function NodePopupButton({ nodeId, className, detailed }: { nodeId: string; className: string; detailed?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const lookupPinnedData = useTaxonomyStore(s => s.lookupPinnedData);
  const camps = useTopic().camps;
  const model = whyNodeCardModel(nodeId, lookupPinnedData(nodeId), camps);
  const close = useCallback(() => setOpen(false), []);
  const unknown = model.missing || !model.title.trim();
  const text = unknown ? `${nodeId} (unknown node)` : model.title;
  // Design t/2474 (p/14#670), as #7806's NodeAnchorRow: the name carries the id a researcher cites; an unknown node's text already has it, so it is not repeated.
  const name = unknown ? `Open node: ${text}` : `Open node: ${text} (${nodeId})`;
  return (
    <>
      <button ref={ref} type="button" className={className} title={nodeId} aria-haspopup="dialog" aria-expanded={open} aria-label={name} onClick={() => setOpen(o => !o)}>
        {detailed && !unknown ? <><code>{nodeId}</code> {text}{model.category ? ` · ${model.category}` : ''}</> : text}
      </button>
      {open && ref.current && <WhyNodePopover nodeId={nodeId} anchor={ref.current} onClose={close} />}
    </>
  );
}
