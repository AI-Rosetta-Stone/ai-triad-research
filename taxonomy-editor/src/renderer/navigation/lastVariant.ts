// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4689: remembers which My/Community tab each tool's library page was last on, so the up-crumb lands on the tab the user was reading.
// t/1936: folded into the one tool-memory store (navigation/toolMemory.ts); this module only keeps the old import path.

export type { LibraryVariantKey } from './toolMemory';
export { setLastVariant, getLastVariant } from './toolMemory';
import { __resetToolMemoryForTest } from './toolMemory';

/** Test-only: clears remembered state between tests. */
export const __resetLastVariantForTest = __resetToolMemoryForTest;
