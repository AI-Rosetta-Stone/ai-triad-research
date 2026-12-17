// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342: the argument-network nodes a plan may target, for the draft prompt's lead-in block. Empty unless `statementLeadIn` is on.

import type { DebateEngineInternals } from './internals.js';
import type { LeadInNodes } from '../prompts/leadIn.js';

/** Spread into the turn-pipeline input: `{ leadInNodes }` when the option is on and the network has nodes, else `{}`. */
export function leadInFields(engine: Pick<DebateEngineInternals, 'config' | 'session'>): { leadInNodes?: LeadInNodes } {
  if (!engine.config.statementLeadIn) return {};
  const nodes = engine.session.argument_network?.nodes;
  if (!nodes || nodes.length === 0) return {};
  const map: Record<string, { speaker: string; text: string; order: number }> = {};
  nodes.forEach((n, order) => { map[n.id] = { speaker: n.speaker as string, text: n.canonical_proposition || n.text, order }; });
  return { leadInNodes: map };
}
