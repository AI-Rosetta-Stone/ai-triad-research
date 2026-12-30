// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2442 (Design t/2442#2): the `Research plan` disclosure under a crux. A visible notice first (never a tooltip), then Copy plan, Copy and open Gemini,
// Copy and open Claude. An open button copies first and opens the site only if the copy worked, with no URL prefill and no auto-send. A blocked clipboard
// shows the plan in a read-only text area, selected, with the two sites as plain links.

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { CLAUDE_URL, GEMINI_URL } from './researchPlan';
import './ResearchPlanBlock.css';
import { WithOpenWindowIcon } from '../shared/OpenWindowIcon';

export const PLAN_NOTICE = "This plan quotes this debate. If you paste it into Gemini or Claude, that text leaves this site and is handled under that service's terms. Nothing is sent until you paste it and send it yourself.";
export const COPY_FAILED = 'Copy failed. Select the text below and copy it yourself.';
export const openFailedLine = (site: string): string => `Copied. Couldn't open ${site}; open it yourself and paste.`;
export const copiedLine = (site: string | null): string => (site
  ? `Copied. If ${site} didn't open, use the link.`
  : 'Copied. Paste it into the message box and send it yourself.');

/** The link under the status line: the browser may block a new tab, and the app cannot tell, so the person always has the site's address (a real link, which sends no referrer). */
function fallbackLink(site: { name: string; url: string }, lead: string) {
  return <>{lead}{lead ? ' ' : ''}<a className="rpl-open-link" href={site.url} target="_blank" rel="noopener noreferrer"><WithOpenWindowIcon text={`Open ${site.name}`} /></a></>;
}

type Status = { kind: 'idle' } | { kind: 'copied'; site: { name: string; url: string } | null } | { kind: 'failed' } | { kind: 'open-failed'; site: string; url: string };

async function copy(text: string): Promise<boolean> {
  try {
    await api.clipboardWriteText(text);
    return true;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'research-plan', level: 'warn', message: 'Research plan: the clipboard write failed; showing the text to copy by hand',
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    return false;
  }
}

/** A plain open link (no copy). A refusal is recorded; the person can still use the address of the site themselves. */
async function openPlain(url: string): Promise<void> {
  try { await api.openExternal(url); } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'research-plan', level: 'warn', message: 'Research plan: the plain open link could not open a tab',
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
  }
}

export function ResearchPlanBlock({ id, text, purpose }: { id: string; text: string; purpose?: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [pending, setPending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const noticeId = `${id}-notice`;
  useEffect(() => { if (status.kind === 'failed') area.current?.select(); }, [status]);
  const run = async (site: { name: string; url: string } | null) => {
    if (pending) return;
    setPending(true);
    try {
      if (!(await copy(text))) { setStatus({ kind: 'failed' }); return; }
      if (!site) { setStatus({ kind: 'copied', site: null }); return; }
      try {
        await api.openExternal(site.url);
        setStatus({ kind: 'copied', site });
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'research-plan', level: 'warn', message: `Research plan: copied, but could not open ${site.name}; showing its link`,
          error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
        });
        setStatus({ kind: 'open-failed', site: site.name, url: site.url });
      }
    } finally {
      setPending(false);
    }
  };
  return (
    <div id={id} className="rpl-block">
      <h5 className="rpl-title">Research plan</h5>
      {purpose != null && <p className="rpl-purpose">{purpose}</p>}
      <p id={noticeId} className="rpl-notice">{PLAN_NOTICE}</p>
      <div className="rpl-actions">
        <button type="button" className="btn btn-xs rpl-primary" aria-describedby={noticeId} disabled={pending} onClick={() => { void run(null); }}>Copy plan</button>
        <button type="button" className="btn btn-ghost btn-xs" aria-describedby={noticeId} disabled={pending} onClick={() => { void run({ name: 'Gemini', url: GEMINI_URL }); }}><WithOpenWindowIcon text="Copy and open Gemini" /></button>
        <button type="button" className="btn btn-ghost btn-xs" aria-describedby={noticeId} disabled={pending} onClick={() => { void run({ name: 'Claude', url: CLAUDE_URL }); }}><WithOpenWindowIcon text="Copy and open Claude" /></button>
      </div>
      <div role="status" aria-live="polite" className="rpl-status">
        {status.kind === 'copied' && <>{copiedLine(status.site?.name ?? null)}{status.site && <> {fallbackLink(status.site, '')}</>}</>}
        {status.kind === 'failed' && COPY_FAILED}
        {status.kind === 'open-failed' && <>{openFailedLine(status.site)} {fallbackLink({ name: status.site, url: status.url }, '')}</>}
      </div>
      {status.kind === 'failed' && (
        <>
          <textarea ref={area} className="rpl-text" readOnly value={text} rows={8} aria-label="Research plan text" />
          <div className="rpl-links">
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => { void openPlain(GEMINI_URL); }}><WithOpenWindowIcon text="Open Gemini" /></button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => { void openPlain(CLAUDE_URL); }}><WithOpenWindowIcon text="Open Claude" /></button>
          </div>
        </>
      )}
    </div>
  );
}
