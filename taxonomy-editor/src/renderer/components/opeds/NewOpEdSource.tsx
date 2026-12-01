// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/276: the source selector and the "Document" source for NewOpEdDialog (Design t/272).
// Kept apart from the dialog so each file stays inside its complexity budget.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type DragEvent as ReactDragEvent } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { documentPickErrorLine, dropRefusalLine, isAppFaultLine } from './documentPickError';

/** One source is active at a time (Design t/272#1). Each mode keeps its value until the dialog closes. */
export type SourceMode = 'topic' | 'web' | 'document';
/** idle = no file; reading = picker and extraction running; ready = text extracted; error = failed or empty. */
export type DocumentState = 'idle' | 'reading' | 'ready' | 'error';
export interface DocumentChoice { name: string; text: string; words: number }

export const SOURCE_MODES: SourceMode[] = ['topic', 'web', 'document'];
const SOURCE_LABELS: Record<SourceMode, string> = { topic: 'Topic', web: 'Web page', document: 'Document' };

/** The last segment of a Windows or POSIX path; undefined for an empty value. */
export function fileNameOf(path: string | undefined): string | undefined {
  const name = path?.split(/[\\/]/).pop()?.trim();
  return name || undefined;
}

/**
 * t/429: split a file name for middle truncation. The tail keeps the extension plus a few characters before it
 * (`…rt-v3.pdf`), the head takes the rest and ellipsizes in CSS. Short names have an empty tail.
 */
export function splitDocName(name: string): { head: string; tail: string } {
  const TAIL_STEM = 4;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : '';
  const stem = ext ? name.slice(0, dot) : name;
  const keep = Math.min(stem.length, TAIL_STEM);
  const tail = stem.slice(stem.length - keep) + ext;
  const head = name.slice(0, name.length - tail.length);
  // A head under 4 characters would ellipsize to nothing useful: keep short names whole.
  return head.length < 4 ? { head: name, tail: '' } : { head, tail };
}

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Whether the active source can be submitted. Only the active mode counts (Design t/272#7). */
export function hasSourceFor(mode: SourceMode, topic: string, url: string, docState: DocumentState, docFile: DocumentChoice | null): boolean {
  if (mode === 'topic') return topic.trim().length > 0;
  if (mode === 'web') return url.trim().length > 0;
  return docState === 'ready' && docFile !== null;
}

/**
 * The visible Start reason (Design t/272#7). Checked in order: the source, then voices, then the key.
 * Undefined when Start is on.
 */
export function sourceStartReason(mode: SourceMode, docState: DocumentState, hasSource: boolean, voiceCount: number, modelHasKey: boolean, docError?: string | null, singleVoice = false): string | undefined {
  if (!hasSource) {
    if (mode === 'topic') return 'Enter a topic';
    if (mode === 'web') return 'Enter a web page URL';
    if (docState === 'reading') return 'Reading the document…';
    // An app fault isn't the file's doing, so the reason points at the other sources, like the error line (t/632#4).
    if (docState === 'error') return isAppFaultLine(docError) ? 'Start from a topic or web page' : 'Choose a readable document';
    return 'Choose a document';
  }
  // t/725 (Design): an anonymous visitor picks one voice and none is preselected, so the reason is a choice.
  if (voiceCount < 1) return singleVoice ? 'Choose a voice' : 'Select at least one voice';
  if (!modelHasKey) return 'No API key configured for the selected model';
  return undefined;
}

/** Radio group for the source; arrow keys move and select, Tab leaves the group (Design t/272#1). */
export function SourceSelector({ sourceMode, setSourceMode, modes }: {
  sourceMode: SourceMode; setSourceMode: (v: SourceMode) => void; modes: SourceMode[];
}) {
  const handleKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const step = e.key === 'ArrowRight' ? 1 : -1;
    const next = (modes.indexOf(sourceMode) + step + modes.length) % modes.length;
    buttons[next]?.focus();
    setSourceMode(modes[next]);
  };
  return (
    <div className="oped-source-selector" role="radiogroup" aria-label="Source" onKeyDown={handleKey}>
      {modes.map(m => {
        const selected = sourceMode === m;
        return (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={`oped-source-seg${selected ? ' is-selected' : ''}`}
            onClick={() => setSourceMode(m)}
          >
            {SOURCE_LABELS[m]}
          </button>
        );
      })}
    </div>
  );
}

/** t/428 (Design p/25#363): the dragged-over state does not rely on colour alone: the border turns solid and the hint changes. */
export const DROP_ACTIVE_HINT = 'Drop the file to read it.';

function DocHint({ dragOver }: { dragOver: boolean }) {
  return <p className="oped-doc-hint">{dragOver ? DROP_ACTIVE_HINT : 'PDF, Word (.docx), plain text or Markdown · up to 10 MB'}</p>;
}

/** The Document field: an empty drop-zone state, or the chosen-file chip (Design t/272#2–6). */
export function DocumentField({ docFile, docState, docError, isAnonymous, onPick, onRemove, onDropFile }: {
  docFile: DocumentChoice | null; docState: DocumentState; docError: string | null;
  isAnonymous: boolean; onPick: () => void; onRemove: () => void;
  /** t/428: a file dropped on the zone, with the same pick-time checks as Choose a file. */
  onDropFile?: (file: File) => void;
}) {
  const reading = docState === 'reading';
  const chooseRef = useRef<HTMLButtonElement>(null);
  const removingRef = useRef(false);
  const [dragOver, setDragOver] = useState(false);
  const canDrop = !!onDropFile && !isAnonymous && !reading;
  const hasFiles = (e: ReactDragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const zoneDrag = canDrop ? {
    onDragEnter: (e: ReactDragEvent) => { if (hasFiles(e)) { e.preventDefault(); setDragOver(true); } },
    onDragOver: (e: ReactDragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDragOver(true); } },
    onDragLeave: (e: ReactDragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); },
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer?.files?.[0]; // the first file only: one document per op-ed
      if (file) onDropFile?.(file);
    },
  } : {};
  // Removing the chip unmounts its × button, so focus would fall to <body>. Hand it to Choose a file (Design t/272#4).
  useEffect(() => {
    if (!docFile && removingRef.current) {
      removingRef.current = false;
      chooseRef.current?.focus();
    }
  }, [docFile]);
  const handleRemove = () => {
    removingRef.current = true;
    onRemove();
  };
  return (
    <div>
      <span className="oped-field-label" id="oped-document-label">
        Document <span className="oped-required-mark" aria-hidden="true">*</span>
      </span>
      {docFile ? (
        <div className={`oped-doc-chip${docState === 'error' ? ' is-error' : ''}`}>
          {/* t/429: middle-truncate so the extension stays visible. The two visual halves are aria-hidden; the
              full name is the accessible name (and the title), so assistive tech never reads a fragment. */}
          <span className="oped-doc-name" title={docFile.name}>
            <span className="oped-doc-name-head" aria-hidden="true">{splitDocName(docFile.name).head}</span>
            <span className="oped-doc-name-tail" aria-hidden="true">{splitDocName(docFile.name).tail}</span>
            <span className="oped-doc-name-full">{docFile.name}</span>
          </span>
          <span className="oped-doc-meta" aria-live="polite">
            {reading ? 'Reading document…' : docState === 'ready' ? `~${docFile.words.toLocaleString()} words` : ''}
          </span>
          <button type="button" className="oped-source-toggle" onClick={onPick} disabled={reading || isAnonymous}>Replace</button>
          <button type="button" className="oped-doc-remove" aria-label={`Remove ${docFile.name}`} onClick={handleRemove} disabled={reading}>×</button>
        </div>
      ) : (
        <div className={`oped-doc-zone${isAnonymous ? ' is-disabled' : ''}${dragOver ? ' is-dragover' : ''}`} aria-disabled={isAnonymous || undefined} {...zoneDrag}>
          {reading ? (
            <p className="oped-doc-status" aria-live="polite">Reading document…</p>
          ) : (
            <button ref={chooseRef} type="button" className="btn" onClick={onPick} disabled={isAnonymous}>
              Choose a file…
            </button>
          )}
          <DocHint dragOver={dragOver} />
        </div>
      )}
      {isAnonymous && <p className="oped-signin-note">Sign in to upload a document.</p>}
      {docError && <p className="oped-doc-error" role="alert">{docError}</p>}
    </div>
  );
}

let warnedDocumentHidden = false;

/**
 * t/634 (Design p/25#160): whether the Document source can run here, asked once each time the dialog opens.
 * `null` while the check runs: the segment stays hidden until it passes, so it never flashes in and out.
 * When the check says no, the segment is hidden and a WARN is recorded once per session.
 */
export function useDocumentExtractionAvailable(open: boolean): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api.documentExtractionAvailable().then((ok) => {
      if (cancelled) return;
      setAvailable(ok);
      if (!ok && !warnedDocumentHidden) {
        warnedDocumentHidden = true;
        getGlobalRecorder()?.record({ type: 'system.error', component: 'oped-new-dialog', level: 'warn', message: 'WARN: the Document source is hidden because document extraction is not available in this build (t/634, t/631)' });
      }
    });
    return () => { cancelled = true; };
  }, [open]);
  return available;
}

/**
 * The picked document and its state. The desktop picker extracts in main; web sends the bytes to
 * /api/documents/extract (web-bridge). Either way the text arrives before the chip shows, so a bad
 * file never reaches create (Design t/272#3–5).
 */
export function useDocumentSource() {
  const [docFile, setDocFile] = useState<DocumentChoice | null>(null);
  const [docState, setDocState] = useState<DocumentState>('idle');
  const [docError, setDocError] = useState<string | null>(null);

  type PickResult = { cancelled: boolean; reason?: string; filePath?: string; fileName?: string; content?: string };
  /** One place for a pick's outcome: the dialog's Choose a file and a dropped file share every check. */
  const applyPick = (res: PickResult) => {
    if (res.reason) {
      // A refusal from the dropped-file path (no path, wrong type, too large...): a plain line, nothing recorded as a fault.
      setDocFile(null);
      setDocState('error');
      setDocError(dropRefusalLine(res.reason));
      return;
    }
    if (res.cancelled || res.content === undefined) {
      setDocState(docFile ? 'ready' : 'idle');
      return;
    }
    // The desktop picker returns the full path; only the file's own name is shown and sent as sourceName (the
    // server takes a bare name only), so no folder or account name ever reaches the chip or the server (t/632).
    const name = res.fileName ?? fileNameOf(res.filePath) ?? 'document';
    const words = countWords(res.content);
    setDocFile({ name, text: res.content, words });
    if (words === 0) {
      setDocState('error');
      setDocError('This file has no readable text.');
      return;
    }
    setDocState('ready');
  };

  const run = async (read: () => Promise<PickResult>) => {
    setDocState('reading');
    setDocError(null);
    try {
      applyPick(await read());
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped-new-dialog', level: 'warn', message: 'WARN: document pick failed; the field shows a plain line, the raw error is recorded here', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      setDocFile(null);
      setDocState('error');
      // t/632: never the raw text (the desktop IPC wrapper carries an ActionableError dump and the user's paths).
      setDocError(documentPickErrorLine(err));
    }
  };

  const pick = () => run(() => api.pickDocumentFile());
  /** t/428: a file dropped on the zone. Desktop: the preload resolves the path and main extracts (no path returns);
   *  web: the bytes go to /api/documents/extract. */
  const dropFile = (file: File) => run(() => api.pickDocumentFromFile(file));

  const remove = () => {
    setDocFile(null);
    setDocState('idle');
    setDocError(null);
  };

  return { docFile, docState, docError, pick, dropFile, remove };
}
