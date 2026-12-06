// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1308 (Design, p/14#295): the node popup of the Why view. The shell (anchoring, sheet, Esc, focus) is PopoverCard's; the content is
// whyNodeCard.ts's, from the taxonomy store: no fetch, and no shared TaxNodeDetail.

import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { OpEdCampTags } from '../opeds/OpEdCampTags';
import { goToPath } from '../../navigation/restore';
import { whyNodeCardModel, type WhyCamp } from './whyNodeCard';
import { PopoverCard } from './PopoverCard';

export { anchoredPosition } from './PopoverCard';

const FULL_POV = { acc: 'accelerationist', saf: 'safetyist', skp: 'skeptic' } as const;

function CampTag({ camp }: { camp: WhyCamp }) {
  return <OpEdCampTags camps={[FULL_POV[camp]]} />;
}

export function WhyNodePopover({ nodeId, anchor, onClose }: { nodeId: string; anchor: HTMLElement; onClose: () => void }) {
  const lookupPinnedData = useTaxonomyStore(s => s.lookupPinnedData);
  const model = whyNodeCardModel(nodeId, lookupPinnedData(nodeId));
  const openInTaxonomy = () => { if (model.taxonomyPath) { onClose(); goToPath(model.taxonomyPath); } };
  return (
    <PopoverCard anchor={anchor} onClose={onClose} code={model.id} title={model.title}>
      {(model.camp || model.category) && (
        <div className="why-node-card-meta">
          {model.camp && <CampTag camp={model.camp} />}
          {model.category && <span className="why-node-card-category">{model.category}</span>}
        </div>
      )}
      {model.missing && <p className="why-node-card-text">No longer in the taxonomy.</p>}
      {model.description && <p className="why-node-card-text">{model.description}</p>}
      {model.taxonomyPath && (
        <button type="button" className="why-node-card-link" onClick={openInTaxonomy}>Open in Taxonomy</button>
      )}
    </PopoverCard>
  );
}
