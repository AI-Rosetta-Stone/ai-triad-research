// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3811 (PI, D-336): a Test my draft debate is not shared to the community in the first version. It can still be exported.
// One rule and one line, read by all four ways to share: useShareToCommunity, DebateDetailPane, DebateTab's row and the location bar.

export const DRAFT_NOT_SHARED = 'A Test my draft debate can\u2019t be shared to the community. You can still export it.';

export function isDraftDebate(debate: object | null | undefined): boolean {
  return (debate as { use?: string } | null | undefined)?.use === 'test_draft';
}
