// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342: the argument-network nodes a plan may target, for the draft prompt's lead-in block. Empty unless `statementLeadIn` is on.

import type { DebateEngineInternals } from './internals.js';
import type { LeadInNode, LeadInNodes } from '../prompts/leadIn.js';
import { seatLabelFor } from '../seatInfo.js';

/** Spread into the turn-pipeline input: `{ leadInNodes }` when the option is on and the network has nodes, else `{}`. */
export function leadInFields(engine: Pick<DebateEngineInternals, 'config' | 'session' | 'topic'>): { leadInNodes?: LeadInNodes } {
  if (!engine.config.statementLeadIn) return {};
  const nodes = engine.session.argument_network?.nodes;
  if (!nodes || nodes.length === 0) return {};
  const map: Record<string, LeadInNode> = {};
  nodes.forEach((n, order) => {
    const speaker = n.speaker as string;
    map[n.id] = { speaker, camp: seatLabelFor(engine.topic, speaker), text: n.canonical_proposition || n.text, order };
  });
  return { leadInNodes: map };
}
