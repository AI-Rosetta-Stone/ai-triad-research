// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2614 (Design spec t/2611#2 §1-§5): what the Show claims toggle adds to a statement card: numbered markers at the end of claim sentences (buttons that open the list
// and focus the claim) and the `Claims in this statement (N)` disclosure, with the claims not located in the text under their own subheading.

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { scrollWithin } from '../../utils/scrollWithin';
import { claimTextsOf, type ClaimItem, type ClaimModel } from './claimHighlight';
import { setShowClaims, useShowClaims, type ClaimsView } from './claimsToggle';
import './ClaimsInStatement.css';

interface ClaimsUi { entryId: string; items: readonly ClaimItem[]; open: boolean; setOpen: (v: boolean) => void; focusClaim: (n: number) => void; listId: string }
const ClaimsUiContext = createContext<ClaimsUi | null>(null);

const trim60 = (t: string): string => (t.length > 60 ? `${t.slice(0, 60)}…` : t);
export const fuzzyNote = 'Matched by wording, approximate.';

/** Owns the disclosure's open state and the focus request, for the markers inside the Markdown and the list under it. */
export function ClaimsProvider({ entryId, items, children }: { entryId: string; items: readonly ClaimItem[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [want, setWant] = useState<number | null>(null);
  const listId = useId();
  const focusClaim = useCallback((n: number) => { setOpen(true); setWant(n); }, []);
  useEffect(() => {
    if (want == null || !open) return;
    const claim = document.getElementById(`${listId}-claim-${want}`);
    claim?.focus({ preventScroll: true });
    scrollWithin(claim, { block: 'nearest' });
    setWant(null);
  }, [want, open, listId]);
  const value = useMemo(() => ({ entryId, items, open, setOpen, focusClaim, listId }), [entryId, items, open, focusClaim, listId]);
  return <ClaimsUiContext.Provider value={value}>{children}</ClaimsUiContext.Provider>;
}

/** The marker at the end of a claim sentence: one button per claim number, `aria-label` `Claim 1 of 4: ...`; absent outside a provider. */
export function ClaimMark(props: Record<string, unknown>) {
  const ui = useContext(ClaimsUiContext);
  const raw = String(props['data-claims'] ?? props.dataClaims ?? '');
  const numbers = raw.split(',').map(Number).filter(n => n > 0);
  if (!ui || numbers.length === 0) return null;
  const total = ui.items.filter(i => i.n != null).length;
  return (
    <sup className="claim-marks">
      {numbers.map((n, k) => {
        const item = ui.items.find(i => i.n === n);
        return (
          <span key={n}>
            {k > 0 && <span aria-hidden="true">,</span>}
            <button type="button" className="claim-mark" aria-label={`Claim ${n} of ${total}: ${trim60(item?.text ?? '')}`} title={item?.kind === 'fuzzy' ? fuzzyNote : undefined}
              aria-expanded={ui.open} aria-controls={ui.listId} onClick={() => ui.focusClaim(n)}>{n}</button>
          </span>
        );
      })}
    </sup>
  );
}

/** `Claims in this statement (N)`, closed by default; the located claims numbered in claim order, then `Not located in the text (N)`. Nothing when there are no claims. */
export function ClaimsDisclosure({ located }: { located: boolean }) {
  const ui = useContext(ClaimsUiContext);
  const ref = useRef<HTMLDivElement>(null);
  if (!ui || ui.items.length === 0) return null;
  const mapped = ui.items.filter(i => i.n != null);
  const rest = ui.items.filter(i => i.n == null);
  return (
    <div className="claims-in-statement" ref={ref}>
      <button type="button" className="claims-toggle" aria-expanded={ui.open} aria-controls={ui.listId} onClick={() => ui.setOpen(!ui.open)}>
        <span aria-hidden="true">{ui.open ? '▾' : '▸'}</span> Claims in this statement ({ui.items.length})
      </button>
      <div id={ui.listId} hidden={!ui.open}>
        {mapped.length > 0 && (
          <ol className="claims-list">
            {mapped.map(i => (
              <li key={i.n} value={i.n as number} id={`${ui.listId}-claim-${i.n}`} tabIndex={-1}>
                {i.text}{i.kind === 'fuzzy' && <span className="claims-approx"> ({fuzzyNote})</span>}
              </li>
            ))}
          </ol>
        )}
        {rest.length > 0 && (
          <>
            {located && <h5 className="claims-unlocated">Not located in the text ({rest.length})</h5>}
            <ul className="claims-list claims-list-plain">{rest.map((i, k) => <li key={k}>{i.text}</li>)}</ul>
          </>
        )}
      </div>
    </div>
  );
}

/** The `Show claims` toggle of a debate view (Brief, Transcript), next to Expand all / Collapse all. Shown only when some statement in the debate has saved claims. */
export function ShowClaimsButton({ view, transcript }: { view: ClaimsView; transcript: readonly { metadata?: unknown }[] | undefined }) {
  const on = useShowClaims(view);
  const any = (transcript ?? []).some(e => claimTextsOf(e.metadata as Record<string, unknown> | undefined).length > 0);
  if (!any) return null;
  return (
    <button type="button" className="debate-link-btn claims-toggle-btn" aria-pressed={on} onClick={() => setShowClaims(view, !on)}>Show claims</button>
  );
}

const NO_ITEMS: readonly ClaimItem[] = [];
/** The statement body with its claims: the provider for the markers, and the disclosure under the body when Show claims is on and the statement has claims. */
export function ClaimsSection({ entryId, model, children }: { entryId: string; model: ClaimModel | null; children: ReactNode }) {
  return (
    <ClaimsProvider entryId={entryId} items={model?.items ?? NO_ITEMS}>
      {children}
      <ClaimsDisclosure located={model?.located ?? false} />
    </ClaimsProvider>
  );
}
