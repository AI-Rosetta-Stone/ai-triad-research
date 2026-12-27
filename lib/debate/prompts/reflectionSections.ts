// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The parts of the reflection prompt that differ between the classic and the scoped instructions (t/3552). */

import { campLabel, exampleNodeId } from './shared-helpers.js';
import type { WordedTopic } from '../topicWording.js';
import {
  SCOPED_CHANGE_RULES, SCOPED_CONSIDER_UNUSED, SCOPED_CONSIDER_WIDER, SCOPED_NEW_NODE_EDGE_RULE,
  SCOPED_SWEEP_RULE, type ReflectionInstructions,
} from './reflectionScoped.js';

export interface ReflectionSections {
  sweepRule: string;
  considerUnused: string;
  considerExtra: string;
  changeRules: string;
  newNodeEdgeRule: string;
  /** How the rules name a new-node suggestion. */
  newKind: string;
  newKindName: string;
  nodeIdRule: string;
  /** What the description's Encompasses line may hold. */
  encompassesLine: string;
  /** The quoted rationale of the edit example. */
  editRationale: string;
  /** The evidence list of the edit example. */
  editEvidence: string;
  /** The first lines of the edit, and of the new-node, example in the reply shape. */
  editKindFields: string;
  newKindFields: string;
}

function classicSections(camps: WordedTopic): ReflectionSections {
  return {
    sweepRule: `Propose an edit here ONLY to record that a node is too vague, too broad, or wrong in a way THIS
debate demonstrated. You may not cite claim ids as evidence for these — there are none.`,
    considerUnused: `5. **Gaps between your taxonomy and your actual argumentation** — Were there nodes you never referenced because they were too vague, too broad, or simply wrong?`,
    considerExtra: '',
    changeRules: `DISPOSITION — each suggestion chooses EXACTLY ONE (they are mutually exclusive):
- "edit_existing": modify an EXISTING node (the default reflection behavior — REVISE / QUALIFY / DEPRECATE below).
- "propose_new": introduce a genuinely NEW POV item AND wire it into the taxonomy with explicit edges. Leave every existing node untouched. Use this only when the debate surfaced a position that (a) has no existing node and (b) needs to be connected to the existing taxonomy to be meaningful.

Edit types (apply when disposition = "edit_existing" — all MODIFY an existing node; to CREATE a new node, use disposition "propose_new"):
- REVISE: update an existing node's label or description to better reflect what the debate revealed. If the revision leaves the description unchanged, **omit this edit entirely**.
- QUALIFY: add caveats or nuance to an existing node based on valid counterarguments. If no caveat is warranted, **omit this edit entirely** — a proposed_description identical to the current description is never valid output.
- DEPRECATE: mark a node as weak/unsupported if the debate effectively refuted it`,
    newNodeEdgeRule: '',
    newKind: 'disposition = "propose_new"',
    newKindName: 'propose_new',
    nodeIdRule: `- node_id rules: For REVISE/QUALIFY/DEPRECATE (the only edit_existing types), node_id MUST be a valid existing ID from YOUR taxonomy above (e.g. "${exampleNodeId(camps, 1, 'beliefs-003')}") — edit_existing NEVER creates a node. New nodes are created only via disposition "propose_new" (which generates the ID and wires edges).`,
    encompassesLine: '"Encompasses: [3-5 sub-themes as comma-separated list]."',
    editRationale: `"In turn S13, ${campLabel(camps, 1)} showed X and I couldn't counter it. That told me..."`,
    editEvidence: '["S13", "S15"]',
    editKindFields: `      "disposition": "edit_existing",
      "edit_type": "revise",`,
    newKindFields: `      "disposition": "propose_new",`,
  };
}

function scopedSections(camps: WordedTopic): ReflectionSections {
  return {
    sweepRule: SCOPED_SWEEP_RULE,
    considerUnused: SCOPED_CONSIDER_UNUSED,
    considerExtra: SCOPED_CONSIDER_WIDER,
    changeRules: SCOPED_CHANGE_RULES,
    newNodeEdgeRule: SCOPED_NEW_NODE_EDGE_RULE,
    newKind: 'change_kind = "new_item"',
    newKindName: 'new_item',
    nodeIdRule: `- node_id rules: for every change_kind except "new_item", node_id MUST be a valid existing ID from YOUR taxonomy above (e.g. "${exampleNodeId(camps, 1, 'beliefs-003')}"). An edit NEVER creates a node; new nodes are created only by "new_item" (which generates the ID and wires edges).`,
    encompassesLine: '"Encompasses: [sub-themes as comma-separated list]." A new node lists 3 to 5. An edit keeps every entry the node has (see SCOPE RULE), even when that is more than five.',
    editRationale: '"<the debate moment, what it showed, and what you changed>"',
    // The evidence rule rejects transcript labels, so a copied example must not carry one (t/3578).
    editEvidence: '["<claim id>"]',
    // Placeholders, not one kind: a small model copies a worked example (t/3571).
    editKindFields: `      "change_kind": "<more_specific | more_general | add_condition | reword | retire>",
      "strength": "<slightly_improve | missed_something | partly_wrong | wrong>",
      "strength_reason": "<the claim and how it ended, in one sentence>",
      "scope_changes": {
        "removed": [{ "entry": "<an Encompasses entry, copied exactly>", "defeated_by": "<claim id>" }],
        "added": [{ "entry": "<a new entry>", "shown_by": "<claim id>" }]
      },`,
    newKindFields: `      "change_kind": "new_item",
      "strength": "<slightly_improve | missed_something | partly_wrong | wrong>",
      "strength_reason": "<the claim and how it ended, in one sentence>",`,
  };
}

export function reflectionSections(instructions: ReflectionInstructions, camps: WordedTopic): ReflectionSections {
  return instructions === 'scoped' ? scopedSections(camps) : classicSections(camps);
}
