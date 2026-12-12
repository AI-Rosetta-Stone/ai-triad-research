// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2053 (PI request): the debate's id where its title is, one click to copy the full id, so it can be pasted into the Debate list search
// (debateIdMatch.ts) or sent to someone. Shows the first 8 characters; the button copies the whole id.

import { useCallback, useEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** How long the button says 'Copied' before it goes back to the id. */
export const COPIED_MS = 2000;
const SHORT_ID_LENGTH = 8;

export function DebateIdCopy({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = useCallback(() => {
    void navigator.clipboard.writeText(id).then(() => {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    }).catch((err: unknown) => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-header', level: 'warn', message: 'Could not copy the debate id to the clipboard',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
  }, [id]);
  if (!id) return null;
  return (
    <span className="debate-hdr-debateid-wrap">
      <button type="button" className="debate-hdr-debateid" onClick={copy} aria-label={`Copy debate ID ${id}`} title={id}>
        ID {id.slice(0, SHORT_ID_LENGTH)}
        <span className="debate-hdr-debateid-action" aria-hidden="true">{copied ? 'Copied' : 'Copy'}</span>
      </button>
      <span className="debate-hdr-debateid-status" aria-live="polite">{copied ? 'Debate ID copied' : ''}</span>
    </span>
  );
}
