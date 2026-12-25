// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3303: what `get-source-marks` answers. The hosted site's GET /api/topic/source-marks shape (t/3154#3), plus the two counts the desktop's list needs.

export type SourceMarksAnswer =
  | { status: 'off' }
  | { status: 'cannot-tell' }
  | {
    status: 'marks';
    /** Live camp nodes the index lists with no source. */
    noSourceNodeIds: string[];
    /** Nodes that cite a document no summary links them to, with how many links the index holds for each. */
    citedDocumentCounts: Record<string, number>;
    /** Live camp nodes that are not a key in the index: nothing is known about them, so they are not marked. */
    nodesNotIndexed: number;
  };
