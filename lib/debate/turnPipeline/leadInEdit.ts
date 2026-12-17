// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342: the readability edit pass keeps a lead-in sentence's form when the turn was drafted with lead-in nodes (the `statementLeadIn` option).
// Its own module (not readabilityEditPass.ts) so a test that replaces the edit pass does not replace this.

/** True exactly when the turn's draft prompt could carry a lead-in block (leadInNodes is set only with the option on). */
export function keepLeadInThroughEdit(input: { leadInNodes?: unknown }): boolean {
  return input.leadInNodes !== undefined;
}
