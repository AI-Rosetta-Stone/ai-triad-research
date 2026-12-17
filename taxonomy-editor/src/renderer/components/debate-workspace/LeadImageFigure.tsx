// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2276 (t/2243): the lead image of a debate, one figure for the Report, the Brief and the Transcript (Design's spec, t/2276#1).
// Presentational: it gets the stored `lead_image` and the bytes' address; DebateLeadImage.tsx fetches the bytes. The credit is the lib's
// `leadImageCredit` text with its labelled parts as anchors, never as HTML. If the image fails to load the whole figure collapses.

import { useState, type ReactNode } from 'react';
import { leadImageCredit, type LeadImage } from '@lib/debate/leadImageCredit';
import './LeadImageFigure.css';

type CreditLink = { label: string; url: string };

/** t/2367: a credit label longer than this is shown cut (library captions can run past 100 characters); the full label is the tooltip. The stored credit is unchanged. */
export const CREDIT_LABEL_MAX = 100;
const CREDIT_LABEL_SHOWN = 80;

/** The label as displayed: itself when short, else its first CREDIT_LABEL_SHOWN characters cut back to the last whole word, then an ellipsis, a closing quote kept when it had one. */
export function shownLabel(label: string): string {
  if (label.length <= CREDIT_LABEL_MAX) return label;
  const closing = label.endsWith('”') ? '”' : '';
  const head = label.slice(0, CREDIT_LABEL_SHOWN);
  const space = head.lastIndexOf(' ');
  return `${(space > CREDIT_LABEL_SHOWN / 2 ? head.slice(0, space) : head).trimEnd()}…${closing}`;
}

/** A second layer behind the server's validation (Second Opinion, t/2243#13): a credit URL becomes a link only if it is a plain https address. */
export function isHttpsUrl(url: string): boolean {
  if (!/^https:\/\/[^\s<>"']+$/.test(url)) return false;
  try { return new URL(url).protocol === 'https:'; } catch { /* telemetry — silent by design */ return false; } // not a URL: render as text
}

/** `text` with each link's label (a substring of it, in order) as an anchor when its URL is https, else plain text. A label not found is skipped, so the text is never lost. */
export function creditParts(text: string, links: readonly CreditLink[], cutLabel?: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  links.forEach((l, i) => {
    const idx = text.indexOf(l.label, at);
    if (idx < 0) return;
    if (idx > at) out.push(text.slice(at, idx));
    const shown = l.label === cutLabel ? shownLabel(l.label) : l.label; // only the work's title is ever cut: creator and licence stay in full (attribution)
    const tip = shown === l.label ? undefined : l.label;
    out.push(isHttpsUrl(l.url) ? <a key={i} href={l.url} target="_blank" rel="noopener noreferrer" title={tip}>{shown}</a> : tip === undefined ? shown : <span key={i} title={tip}>{shown}</span>);
    at = idx + l.label.length;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/**
 * `src` undefined = the bytes are still loading: the frame is reserved from the stored size (no caption yet) so the content below does not jump (Design,
 * p/25#1159). `src` null = there is no image to show (null or refused read): nothing. A load failure collapses the figure; it resets when `src` changes.
 */
export function LeadImageFigure({ leadImage, src }: { leadImage: LeadImage | null | undefined; src: string | null | undefined }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!leadImage || src === null) return null;
  const aspect = { aspectRatio: `${leadImage.width} / ${leadImage.height}` };
  if (src === undefined) {
    return <figure className="lead-image" data-testid="debate-lead-image-pending" aria-hidden="true"><div className="lead-image-frame lead-image-pending" style={aspect} /></figure>;
  }
  if (failedSrc === src) return null;
  const credit = leadImageCredit(leadImage);
  return (
    <figure className="lead-image" data-testid="debate-lead-image">
      <div className="lead-image-frame" style={aspect}>
        <img className="lead-image-img" src={src} alt={leadImage.alt} width={leadImage.width} height={leadImage.height} onError={() => setFailedSrc(src)} />
      </div>
      <figcaption className="lead-image-credit">{creditParts(credit.text, credit.links, credit.links[0]?.label)}</figcaption>
    </figure>
  );
}
