// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3812 (PI D-336): a debate made with "Test my draft" holds someone's unpublished draft, so no route may make it public in the first version. */
export function isTestDraftDebate(debate: unknown): boolean {
  return typeof debate === 'object' && debate !== null && (debate as { use?: unknown }).use === 'test_draft';
}

/** The refusal's body. It carries no debate text or title. */
export const TEST_DRAFT_REFUSAL = { error: 'A Test my draft debate can’t be shared yet. You can still export it.', code: 'test_draft_not_shareable' } as const;

/** Thrown by a store that loads the debate itself (the public share link), for its route to answer with the refusal above. */
export class TestDraftShareError extends Error {
  constructor() { super(TEST_DRAFT_REFUSAL.error); this.name = 'TestDraftShareError'; }
}
