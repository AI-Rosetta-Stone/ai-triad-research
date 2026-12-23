// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2370: CATALOG_TEMPLATE_SOUL moved out of promptCatalog.ts so the per-group modules can import it
// without a value cycle (promptCatalog.ts imports the group modules; a cycle back would TDZ-crash).
import type { PovInfo } from '@lib/debate/types';
import type { CampSlice } from '@lib/debate/campSlice';

/** t/4007: the debate builders now require a soul. These catalog entries are display templates with
 *  placeholder POVs, which used to resolve to no soul, so the character, boundary and recap blocks
 *  rendered empty. This placeholder carries only identity fields: no `voice`, `boundaries`,
 *  `value_hierarchy`, `epistemic_stance` or `anti_patterns`, so those blocks still render empty and the
 *  templates are unchanged. The cast is deliberate and confined to this display-only use. */
export const CATALOG_TEMPLATE_SOUL = { label: '{debater}', pov: '{pov}', personality: '{personality}' } as unknown as PovInfo;

/** t/2880: the catalog shows templates, so its "You are debating" list is a placeholder, not any topic's camps. */
export const CATALOG_TEMPLATE_OPPONENTS = {
  camps: { id: '{topic_id}', campKeys: ['{opponent_pov}'], camps: [{ key: '{opponent_pov}', label: '{opponent}' }] } as unknown as CampSlice,
};
