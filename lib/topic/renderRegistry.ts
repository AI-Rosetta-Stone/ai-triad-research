// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2966: the one builder of the prompt renderer's slot registry. A loader calls this and copies no field by hand, so a field added to the registry reaches it.

import type { RenderRegistryEntry } from './promptRender.js';
import { WORDING_SLOTS, type WordingSlotMeta } from './wording.js';

export function renderRegistry(slots: readonly WordingSlotMeta[] = WORDING_SLOTS): Record<string, RenderRegistryEntry> {
  return Object.fromEntries(slots.map(({ id, usedBy: _usedBy, ...entry }) => [id, entry]));
}
