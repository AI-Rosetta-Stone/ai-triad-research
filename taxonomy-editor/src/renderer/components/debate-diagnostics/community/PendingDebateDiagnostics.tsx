// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3054, t/3065: what an admin sees before approving a debate that carries diagnostics: exactly what would be published.
 *  The raw JSON is shown beside the entry view so nothing goes out unseen (Security t/3051#8.F). Everything here is another
 *  user's text: no chat sidebar, no HTML. */

import { useCallback, useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateSession } from '../../../types/debate';
import { EntryDetail, entryLabel } from '../entryDetail';
import { useCampFacts } from '../camps';
import { mergePublishedDiagnostics, stripRawDiagnostics, type PublishedDiagnosticsFile } from './publishedDiagnostics';
import './CommunityDiagnostics.css';

type Preview = { kind: 'loading' } | { kind: 'error' } | { kind: 'none' } | { kind: 'ready'; file: PublishedDiagnosticsFile };

function RawJson({ label, value }: { label: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{label}</summary>
      {open && <pre className="community-diag-json">{JSON.stringify(value, null, 2)}</pre>}
    </details>
  );
}

function PreviewBody({ debate, file }: { debate: DebateSession; file: PublishedDiagnosticsFile }) {
  const camps = useCampFacts();
  const [entryId, setEntryId] = useState(debate.transcript[0]?.id ?? '');
  const merged = mergePublishedDiagnostics(stripRawDiagnostics(debate), file);
  const { entries, ...diagnosticsRest } = (file.diagnostics ?? {}) as { entries?: Record<string, unknown> };
  return (
    <>
      <RawJson label="Everything else that would be published (raw)" value={{ ...file, diagnostics: diagnosticsRest }} />
      <div className="community-diag-split">
        <ul className="community-diag-list">
          {debate.transcript.map(e => (
            <li key={e.id}>
              <button type="button" className="btn" aria-current={e.id === entryId || undefined} onClick={() => setEntryId(e.id)}>
                {entryLabel(debate, e.id, camps.name)}
              </button>
            </li>
          ))}
        </ul>
        <div className="community-diag-entry">
          <RawJson key={entryId} label="This entry's diagnostics (raw)" value={entries?.[entryId] ?? null} />
          <EntryDetail debate={merged} entryId={entryId} host="window" hosted={false} onSelectEntry={setEntryId} />
        </div>
      </div>
    </>
  );
}

export function PendingDebateDiagnostics({ submissionId, debate, onClose }: { submissionId: string; debate: unknown; onClose: () => void }) {
  const [preview, setPreview] = useState<Preview>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(a => a + 1), []);

  useEffect(() => {
    let cancelled = false;
    setPreview({ kind: 'loading' });
    api.loadPendingDebateDiagnostics(submissionId).then(
      r => { if (!cancelled) setPreview(r.published ? { kind: 'ready', file: r.file } : { kind: 'none' }); },
      (err: unknown) => {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'pending-diagnostics', level: 'error', message: `Failed to load the diagnostics preview (submission ${submissionId})`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        if (!cancelled) setPreview({ kind: 'error' });
      },
    );
    return () => { cancelled = true; };
  }, [submissionId, attempt]);

  const session = debate as DebateSession | null;
  return (
    <section className="community-diag-preview" aria-label="Diagnostics that would be published">
      <header className="community-diag-preview-head">
        <h3>Diagnostics that would be published</h3>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </header>
      {preview.kind === 'loading' && <p role="status">Loading diagnostics…</p>}
      {preview.kind === 'none' && <p>This submission would publish no diagnostics.</p>}
      {preview.kind === 'error' && (
        <p role="alert">Couldn&apos;t load the diagnostics. <button type="button" className="btn" onClick={retry}>Retry</button></p>
      )}
      {preview.kind === 'ready' && (Array.isArray(session?.transcript)
        ? <PreviewBody debate={session} file={preview.file} />
        : <RawJson label="Everything that would be published (raw)" value={preview.file} />)}
    </section>
  );
}
