// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The answer of `GET /api/topic/source-marks` (t/3154, shape posted as t/3154#3). All three are HTTP 200. */
export type SourceMarksAnswer =
  | { status: 'marks'; noSourceNodeIds: string[]; indexBuiltAt: string }
  | { status: 'off' }
  | { status: 'cannot-tell' };
