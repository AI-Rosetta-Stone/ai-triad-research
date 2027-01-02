// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Where a Test my draft prompt is stored for re-use (t/4017). A critic's calls on one passage open with the same text, so
// Claude can charge the re-read price for it. Only the request is marked: no word and no order changes. Browser-safe.

const END_OF_DRAFT = '=== END THE WHOLE DRAFT (background) ===';
const TASK = '\n\nPURPOSE: TEST A DRAFT';

/**
 * The offsets to store the prompt up to (`GenerateOptions.cachePrefixEnds`): the end of the whole draft, which every call
 * of a critic on a passage shares, and, when earlier parts follow it, the end of those, which its rounds share. None for
 * a prompt that does not carry the draft as background.
 */
export function draftCacheMarks(prompt: string): number[] {
  const at = prompt.indexOf(END_OF_DRAFT);
  if (at < 0) return [];
  const draft = at + END_OF_DRAFT.length;
  const task = prompt.lastIndexOf(TASK);
  return task > draft && prompt.slice(draft, task).trim() ? [draft, task] : [draft];
}
