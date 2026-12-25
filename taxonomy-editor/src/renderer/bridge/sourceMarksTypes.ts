// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The answer of `GET /api/topic/source-marks` (t/3154#3) and of the desktop's `getSourceMarks` (t/3303). The hosted site names only unsourced nodes (D-148);
 *  the desktop also gives each cited node's document count. */
export type SourceMarksAnswer =
  | { status: 'marks'; noSourceNodeIds: string[]; citedDocumentCounts?: Record<string, number>; nodesNotIndexed?: number }
  | { status: 'off' }
  | { status: 'cannot-tell' };
