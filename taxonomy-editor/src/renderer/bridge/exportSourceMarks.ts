// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3305 (docs/ux/new-topic-flow.md 8.1): an exported debate marks its references to points with no source, as the screen does.
// The marks are read at export time. An export is never held back by them: a failed or "cannot tell" read exports without, with a WARN.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { ExportSourceMarks } from '@lib/debate/debateExport';
import type { SourceMarksAnswer } from './sourceMarksTypes';

export async function withSourceMarks<O extends object>(
  format: string | undefined, read: () => Promise<SourceMarksAnswer>, options: O | undefined,
): Promise<(O & { sourceMarks?: ExportSourceMarks }) | O | undefined> {
  // JSON is the session as saved: it takes no options.
  if (!format || format === 'json') return options;
  try {
    const answer = await read();
    if (answer.status === 'marks') {
      return { ...(options as O), sourceMarks: { noSourceNodeIds: answer.noSourceNodeIds, citedDocumentCounts: answer.citedDocumentCounts } };
    }
    if (answer.status !== 'off') {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'export-source-marks', level: 'warn', message: `The export carries no source marks: the answer was '${answer.status}'` });
    }
  } catch (err) {
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'export-source-marks', level: 'warn', message: 'The export carries no source marks: they could not be read', error: { name: e.name ?? 'Error', message: String(err), stack: e.stack } });
  }
  return options;
}
