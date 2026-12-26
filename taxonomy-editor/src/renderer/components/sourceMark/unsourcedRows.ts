// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3305 (docs/ux/new-topic-flow.md 8.3): the rows of the 'Nodes without summary evidence' page and its exported table.

import type { SourceMarks } from './useSourceMarks';
import { CITED_LABEL, NO_SOURCE_LABEL } from './SourceMark';

export type Level = 'cited' | 'none';

export interface CampNodes {
  label: string;
  prefix: string;
  key: string;
  nodes: readonly { id: string; label: string; category: string; debate_refs?: string[] }[];
}

export interface UnsourcedRow {
  id: string;
  label: string;
  campKey: string;
  campPrefix: string;
  camp: string;
  kind: string;
  level: Level;
  /** Documents the node cites (the cited level), and debates that used it. */
  documents: number;
  debates: number;
}

export function unsourcedRows(marks: SourceMarks, camps: readonly CampNodes[]): UnsourcedRow[] {
  if (marks.kind !== 'marks') return [];
  return camps.flatMap((camp) => camp.nodes.flatMap((node) => {
    const documents = marks.cited.get(node.id);
    if (documents === undefined && !marks.noSource.has(node.id)) return [];
    return [{
      id: node.id, label: node.label, campKey: camp.key, campPrefix: camp.prefix, camp: camp.label, kind: node.category,
      level: documents === undefined ? 'none' : 'cited', documents: documents ?? 0, debates: node.debate_refs?.length ?? 0,
    } satisfies UnsourcedRow];
  }));
}

/** A node's category is stored in the plural ('Beliefs'); one node is one of them. */
export const kindName = (category: string): string => category.replace(/s$/, '');

/** A cell that a spreadsheet reads as text: quoted, and never starting a formula. */
function cell(value: string | number): string {
  const text = String(value);
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
}

export function unsourcedCsv(rows: readonly UnsourcedRow[]): string {
  const header = ['Node id', 'Node', 'Perspective', 'Kind', 'State', 'Documents cited', 'Debates that used it'];
  const body = rows.map((r) => [r.id, r.label, r.camp, kindName(r.kind), r.level === 'cited' ? CITED_LABEL : NO_SOURCE_LABEL, r.documents, r.debates]);
  return [header, ...body].map((line) => line.map(cell).join(',')).join('\r\n');
}
