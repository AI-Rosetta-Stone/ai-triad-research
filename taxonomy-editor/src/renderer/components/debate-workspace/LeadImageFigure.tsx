// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2276 (t/2243): the lead image of a debate, one figure for the Report, the Brief and the Transcript (Design's spec, t/2276#1).
// Presentational: it gets the stored `lead_image` and the bytes' address; DebateLeadImage.tsx fetches the bytes. The credit is the lib's
// `leadImageCredit` text with its labelled parts as anchors, never as HTML. If the image fails to load the whole figure collapses.

import { useState, type ReactNode } from 'react';
import { leadImageCredit, type LeadImage } from '@lib/debate/leadImageCredit';
import './LeadImageFigure.css';

type CreditLink = { label: string; url: string };

/** A second layer behind the server's validation (Second Opinion, t/2243#13): a credit URL becomes a link only if it is a plain https address. */
export function isHttpsUrl(url: string): boolean {
  if (!/^https:\/\/[^\s<>"']+$/.test(url)) return false;
  try { return new URL(url).protocol === 'https:'; } catch { /* telemetry — silent by design */ return false; } // not a URL: render as text
}

/** `text` with each link's label (a substring of it, in order) as an anchor when its URL is https, else plain text. A label not found is skipped, so the text is never lost. */
export function creditParts(text: string, links: readonly CreditLink[]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  links.forEach((l, i) => {
    const idx = text.indexOf(l.label, at);
    if (idx < 0) return;
    if (idx > at) out.push(text.slice(at, idx));
    out.push(isHttpsUrl(l.url) ? <a key={i} href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a> : l.label);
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
      <figcaption className="lead-image-credit">{creditParts(credit.text, credit.links)}</figcaption>
    </figure>
  );
}
