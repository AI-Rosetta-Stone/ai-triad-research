// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3798 (mock-up 2-table-export): the two exports. A failure is shown and recorded.

import { useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { documentOf, saveFile, spreadsheetOf } from './draftExport';

export const EXPORT_FAILED = 'The file could not be made. Try again.';

export function DraftExportButtons({ draft, title, campLabel, viewpoints, sources }: { viewpoints: readonly string[]; draft: DraftTest; title: string; campLabel: (id: string) => string; sources?: () => readonly string[] }) {
  const [failed, setFailed] = useState(false);
  const run = async (kind: 'sheet' | 'document') => {
    setFailed(false);
    try {
      const bytes = kind === 'sheet' ? await spreadsheetOf(draft, campLabel, viewpoints) : await documentOf(draft, title, campLabel, viewpoints, sources?.() ?? []);
      saveFile(bytes, `problems-to-fix.${kind === 'sheet' ? 'xlsx' : 'docx'}`, kind);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-export', level: 'error', message: `The ${kind} export failed`, error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } });
      setFailed(true);
    }
  };
  return (
    <div className="dp-export">
      <button type="button" className="btn btn-sm" title="One row per problem, for tracking" onClick={() => void run('sheet')}>Export spreadsheet (.xlsx)</button>
      <button type="button" className="btn btn-sm" title="The same list with your text, the replies and sources" onClick={() => void run('document')}>Export document (.docx)</button>
      <span className="dp-error" role="alert">{failed ? EXPORT_FAILED : ''}</span>
    </div>
  );
}
