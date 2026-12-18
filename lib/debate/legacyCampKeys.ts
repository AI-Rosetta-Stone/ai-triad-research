// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The camp keys the legacy LoadedTaxonomy shape holds as named fields. Its own module with NO imports: the renderer reaches campAccessors.ts, and
// taxonomyLoader.ts (which used to hold this) imports child_process and lib/url-fetch, which the renderer bundle must not reach (t/2551 gate; #7759's
// build failed on it). taxonomyLoader.ts re-exports both names, so existing imports keep working.

/** LEGACY SHAPE: this constant and the LoadedTaxonomy interface go when the last caller has moved to TopicTaxonomy, which must happen before phase 4 (PA, t/2063#7). */
export const LEGACY_CAMP_KEYS = ['accelerationist', 'safetyist', 'skeptic'] as const;
export type LegacyCampKey = typeof LEGACY_CAMP_KEYS[number];
