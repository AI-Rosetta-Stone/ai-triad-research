// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 condition 1: the web export's Markdown, text, PDF and package formats read the debate with the topic's camps, which the asking
// component passes (DebateTab: useTopic()). Kept out of web-bridge.ts, which is at its line budget.

import { ActionableError } from '@lib/debate/errors';
import type { CampSlice } from '@lib/debate/campSlice';

/** The export options with their camps, or a refusal when there are none: a brief-bearing export is never built with no topic. */
export function briefExportOptions<O extends { camps?: CampSlice }>(format: string, exportOptions: O | undefined): O & { camps: CampSlice } {
  const camps = exportOptions?.camps;
  if (!camps) {
    throw new ActionableError({
      goal: `Export the debate as ${format}`,
      problem: "The export options carry no topic camps, so the synthesis brief cannot be built for the debate's topic",
      location: 'src/renderer/bridge/web-bridge.ts exportDebateToFile',
      nextSteps: ['Pass the camps of the topic the debate is read under (useTopic()) in the export options, as DebateTab does'],
    });
  }
  return { ...(exportOptions as O), camps };
}
