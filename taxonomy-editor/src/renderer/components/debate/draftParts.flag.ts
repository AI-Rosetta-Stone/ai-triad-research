// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3839: whether Start cuts a draft into parts and opens the check of the parts. While off, Test my draft is an
 *  ordinary debate. On in the desktop app only (PI, D-364, t/3885); the website build (`VITE_TARGET` 'web') stays off
 *  until the PI has tried it and says yes again. */
export const DRAFT_PARTS_ENABLED: boolean = import.meta.env.VITE_TARGET !== 'web';
