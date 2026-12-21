// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { ConflictFile } from '../../../types/taxonomy';
import { campFile, campKeysOf, type CampFileState } from '../../useTaxonomyStore/campFiles';

// t/1590 step 4: the text createConflictDebate hands to createDebate as the debate's source, built from one conflict and the
// loaded taxonomy. Pure: reads its arguments only. A leaf: slices/sessionSlice.ts imports it, never the reverse (dependency-cruiser
// debate-shared-not-to-slices). Behaviour is the original inline code, moved: the same lines in the same order, a heading
// preceded by a blank line for each non-empty section.

type TaxNode = { id: string; label: string; description: string };
type NodeFile = { nodes: TaxNode[] } | null | undefined;
/** The part of the taxonomy store the source text reads: its camp keys and files, plus the situations file. */
export type ConflictTaxonomy = CampFileState & { situations?: NodeFile };

const nodeLine = (n: TaxNode): string => `[${n.id}] ${n.label}: ${n.description}`;

/** The lines for one linked taxonomy id: the first POV file holding it, then the situations file when it holds it too. */
function linkedNodeLines(linkedId: string, taxState: ConflictTaxonomy): string[] {
  const lines: string[] = [];
  for (const pov of campKeysOf(taxState)) {
    const node = campFile(taxState, pov)?.nodes.find(n => n.id === linkedId);
    if (node) {
      lines.push(nodeLine(node));
      break;
    }
  }
  const sitNode = taxState.situations?.nodes.find(n => n.id === linkedId);
  if (sitNode) lines.push(nodeLine(sitNode));
  return lines;
}

/** A section: nothing when it has no entries, else a blank line, the heading and the entry lines. */
function section(heading: string, entryLines: string[], hasEntries: boolean): string[] {
  return hasEntries ? ['', heading, ...entryLines] : [];
}

/** The source text of a conflict debate: the conflict, its documented instances, the taxonomy nodes it links and the human notes. */
export function buildConflictSource(conflict: ConflictFile, taxState: ConflictTaxonomy): string {
  const lines: string[] = [
    `=== CONFLICT: ${conflict.claim_id} ===`,
    `Claim: ${conflict.claim_label}`,
    `Description: ${conflict.description}`,
    `Status: ${conflict.status}`,
    ...section('=== DOCUMENTED INSTANCES ===',
      conflict.instances.map(inst => `- [${inst.doc_id}] (${inst.stance}): ${inst.assertion}`),
      conflict.instances.length > 0),
    ...section('=== LINKED TAXONOMY NODES ===',
      conflict.linked_taxonomy_nodes.flatMap(linkedId => linkedNodeLines(linkedId, taxState)),
      conflict.linked_taxonomy_nodes.length > 0),
    ...section('=== HUMAN NOTES ===',
      conflict.human_notes.map(note => `- ${note.author} (${note.date}): ${note.note}`),
      conflict.human_notes.length > 0),
  ];
  return lines.join('\n');
}
