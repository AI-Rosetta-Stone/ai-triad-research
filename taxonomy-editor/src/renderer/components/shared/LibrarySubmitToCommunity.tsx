// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1741 (Design docs/ux/oped-submit-to-community.md): the op-ed library's My-row action. It used to be labelled "Share" and toast "Share link copied",
// but it SUBMITS the op-ed to the community (an admin's is approved on the spot). Now: the label says what it does, a confirm names the outcome for
// an admin ("published right away") or anyone else ("review queue"), ONE toast from the result, errors toast as errors, and a guest sees the action
// disabled with the reason. A page opts in with config.submitToCommunity; Chats and Debates keep their own "Share" until Design says otherwise.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDialog } from './useDialog';
import './DialogOverlay.css';

export const SUBMIT_LABEL = 'Submit to Community';
export const GUEST_HINT = 'Sign in to submit';
export const GUEST_TOAST = 'Sign in to submit to the community.';
const ERROR_TOAST_MS = 6000;

export interface SubmitCopy { body: string; confirm: string; success: string }
/** `noun` is the thing the page lists: 'op-ed' (Op-Eds), 'chat' (Chats), 'debate' (Debates). */
export const submitCopy = (isAdmin: boolean, noun = 'op-ed'): SubmitCopy => isAdmin
  ? { body: `As an admin, your ${noun} is published to Community right away. It skips the review queue.`, confirm: 'Publish', success: 'Published to the community' }
  : { body: `Your ${noun} goes to the review queue. An admin approves it before it appears under Community.`, confirm: 'Submit', success: 'Submitted for review' };

/** The server's reason, when it gave one: the thrown text ends with the response body (`{"error":"..."}`), else the message. */
export function submitErrorText(err: unknown): string {
  const text = String((err as { problem?: unknown; message?: unknown } | null)?.problem ?? (err as Error | null)?.message ?? err);
  if (/already/i.test(text)) return 'Already shared to the community.';
  const m = text.match(/"(?:error|message)"\s*:\s*"([^"]+)"/);
  return m ? m[1] : text.replace(/^[A-Za-z ]*Error:\s*/, '').slice(0, 160);
}

interface Ctx { request: (row: unknown) => void; guest: boolean; toast: (msg: string, ms?: number) => void }
const SubmitCtx = createContext<Ctx | null>(null);

function ConfirmDialog({ title, copy, busy, onCancel, onConfirm }: { title: string; copy: SubmitCopy; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { dialogRef, titleId } = useDialog({ onCancel, initialFocusRef: cancelRef });
  return (
    <div className="dialog-overlay">
      <div ref={dialogRef} className="dialog" role="dialog" aria-modal aria-labelledby={titleId}>
        <h3 id={titleId}>Submit to the community?</h3>
        <p><strong>{title}</strong></p>
        <p>{copy.body}</p>
        <div className="dialog-actions">
          <button ref={cancelRef} type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>{busy ? 'Submitting…' : copy.confirm}</button>
        </div>
      </div>
    </div>
  );
}

/** `ownDialog` (t/3055, debates): onSubmit asks with its own dialog, so none is shown here. It answers false when the person cancels (no toast),
 *  or a message to toast instead of the usual success line. */
export function SubmitToCommunityProvider<T>({ enabled, isAdmin, anonymous, noun, getTitle, onSubmit, toast, children, ownDialog }: {
  enabled: boolean; noun?: string; isAdmin: boolean; anonymous: boolean; getTitle: (row: T) => string; onSubmit: (row: T) => unknown; ownDialog?: boolean;
  toast: (msg: string, ms?: number) => void; children: ReactNode;
}) {
  const [pending, setPending] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const copy = submitCopy(isAdmin, noun);
  const run = async (row: T) => {
    setBusy(true);
    try {
      const outcome = await onSubmit(row);
      if (outcome !== false) toast(typeof outcome === 'string' ? outcome : copy.success);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'library-submit', level: 'error', message: 'Submit to the community failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      toast(submitErrorText(err), ERROR_TOAST_MS);
    }
    setBusy(false);
    setPending(null);
  };
  const confirm = () => { if (pending !== null && !busy) void run(pending); };
  const runRef = useRef(run);
  runRef.current = run;
  const request = useCallback((row: unknown) => { if (ownDialog) void runRef.current(row as T); else setPending(row as T); }, [ownDialog]);
  const value = useMemo<Ctx>(() => ({ request, guest: anonymous, toast }), [request, anonymous, toast]);
  return (
    <SubmitCtx.Provider value={enabled ? value : null}>
      {children}
      {enabled && pending !== null && <ConfirmDialog title={getTitle(pending)} copy={copy} busy={busy} onCancel={() => { if (!busy) setPending(null); }} onConfirm={confirm} />}
    </SubmitCtx.Provider>
  );
}

/** The action. `menu` is the phone menu item. Renders nothing when the page did not opt in. */
/** `canSubmit` (t/2467): a row it refuses shows no action at all (a debate copied from the community is never submitted again). */
export function SubmitToCommunityControl({ row, variant, onDone, canSubmit }: { row: unknown; variant: 'row' | 'menu'; onDone?: () => void; canSubmit?: (row: unknown) => boolean }) {
  const ctx = useContext(SubmitCtx);
  if (!ctx || canSubmit?.(row) === false) return null;
  const act = () => { onDone?.(); if (ctx.guest) ctx.toast(GUEST_TOAST); else ctx.request(row); };
  if (variant === 'menu') {
    return (
      <button type="button" role="menuitem" className="lib-phone-menu-item" aria-disabled={ctx.guest || undefined} onClick={act}>
        {SUBMIT_LABEL}{ctx.guest && <span className="lib-phone-menu-sub">{GUEST_HINT}</span>}
      </button>
    );
  }
  return (
    <button type="button" className="lib-action-btn" aria-disabled={ctx.guest || undefined} title={ctx.guest ? GUEST_HINT : undefined} onClick={act}>{SUBMIT_LABEL}</button>
  );
}

export const useSubmitToCommunityActive = (): boolean => useContext(SubmitCtx) !== null;
