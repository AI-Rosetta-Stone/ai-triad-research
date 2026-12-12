// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1308 (Design, p/14#295): the node popup of the Why view. The shell (anchoring, sheet, Esc, focus) is PopoverCard's; the content is
// whyNodeCard.ts's, from the taxonomy store: no fetch, and no shared TaxNodeDetail.

import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { goToPath } from '../../navigation/restore';
import { useTopic } from '../../topic/TopicProvider';
import { whyNodeCardModel, type WhyCamp } from './whyNodeCard';
import { PopoverCard } from './PopoverCard';
import { PerspectiveProfileButton, PROFILE_BUTTON_SUFFIX } from './PerspectiveCard';
import '../opeds/OpEdCampTags.css';

export { anchoredPosition } from './PopoverCard';

const FULL_POV = { acc: 'accelerationist', saf: 'safetyist', skp: 'skeptic' } as const;
const CAMP_NAME = { acc: 'Accelerationist', saf: 'Safetyist', skp: 'Skeptic' } as const;
/** Read after the visible camp name (Design p/409#46): '<Camp> perspective, read the profile'. */
export const CAMP_PROFILE_SUFFIX = PROFILE_BUTTON_SUFFIX;

/** t/1398 (Design p/409#46, option A): the popup's camp tag opens the Perspective profile dialog in one action. No card
 *  inside this card: PopoverCard closes on any outside press, so a nested card would close its parent and lose the click.
 *  Focus goes to the row that opened this popup first, so the dialog (useDialog) returns focus there when it closes. */
function CampProfileButton({ camp, anchor, onClose }: { camp: WhyCamp; anchor: HTMLElement; onClose: () => void }) {
  return (
    <PerspectiveProfileButton
      camp={FULL_POV[camp]}
      className={`oped-camptag oped-camptag-${camp} why-node-card-camp`}
      beforeOpen={() => {
        // PopoverCard's unmount also returns focus to the anchor; doing it first keeps the order independent of effect timing.
        anchor.focus({ preventScroll: true });
        onClose();
      }}
    >
      <span className="oped-camptag-dot" aria-hidden="true" />
      {CAMP_NAME[camp]}
    </PerspectiveProfileButton>
  );
}

export function WhyNodePopover({ nodeId, anchor, onClose }: { nodeId: string; anchor: HTMLElement; onClose: () => void }) {
  const topic = useTopic();
  const lookupPinnedData = useTaxonomyStore(s => s.lookupPinnedData);
  const model = whyNodeCardModel(nodeId, lookupPinnedData(nodeId));
  const openInTaxonomy = () => { if (model.taxonomyPath) { onClose(); goToPath(topic, model.taxonomyPath); } };
  return (
    <PopoverCard anchor={anchor} onClose={onClose} code={model.id} title={model.title}>
      {(model.camp || model.category) && (
        <div className="why-node-card-meta">
          {model.camp && <CampProfileButton camp={model.camp} anchor={anchor} onClose={onClose} />}
          {model.category && <span className="why-node-card-category">{model.category}</span>}
        </div>
      )}
      {model.missing && <p className="why-node-card-text">No longer in the taxonomy.</p>}
      {model.aphorism && <p className="why-node-card-aphorism">&ldquo;{model.aphorism}&rdquo;</p>}
      {model.description && <p className="why-node-card-text">{model.description}</p>}
      {model.taxonomyPath && (
        <button type="button" className="why-node-card-link" onClick={openInTaxonomy}>Open in Taxonomy</button>
      )}
    </PopoverCard>
  );
}
