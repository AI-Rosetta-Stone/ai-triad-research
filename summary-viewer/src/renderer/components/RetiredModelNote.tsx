// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3880: the visible note for a saved model id the catalog retired (Design, p/426): muted, with an icon,
// under the model row, describing the picker; gone once the person picks a model themselves (store clears it).
// Prop-driven on purpose: importing the store here would pull its module-load localStorage read into every
// test that renders the row.
export interface RetiredModelNoteProps {
  note: string | null;
}

/** The picker's aria-describedby value: the Ollama state line and/or this note, when either is showing. */
export function describedByFor(ollamaLine: boolean, note: string | null): string | undefined {
  const ids = [ollamaLine ? 'ollama-state-line' : null, note ? 'retired-model-note' : null]
    .filter((id): id is string => id !== null);
  return ids.length ? ids.join(' ') : undefined;
}

export default function RetiredModelNote({ note }: RetiredModelNoteProps) {
  if (!note) return null;
  return (
    <div id="retired-model-note" className="settings-state-line settings-state-line--below-row settings-state-line--muted">
      <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12" fill="currentColor">
        <path fillRule="evenodd" d="M8 1 15.5 14.5H.5ZM7.25 5.75h1.5v4.5h-1.5Zm0 6h1.5v1.5h-1.5Z" />
      </svg>
      <span>{note}</span>
    </div>
  );
}