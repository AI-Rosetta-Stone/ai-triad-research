// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3683 rule, mirrored from the Taxonomy Editor's settings dialog (t/3704): a listing that failed.
// Z.AI has no model list to read, and a missing key is nothing to check: neither is a failure, so
// neither row goes amber.
export const listingFailed = (backend: string, r: { ok: boolean; error?: string }): boolean =>
  !r.ok && backend !== 'zai' && r.error !== 'No API key configured';

// t/3683: an ActionableError arrives as a multi-line block; a row shows only what went wrong.
export const plainReason = (error: string): string => /^\s*Error:\s+(.+)$/m.exec(error)?.[1] ?? error;