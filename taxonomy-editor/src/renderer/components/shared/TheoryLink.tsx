// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * TheoryLink (t/2343, unified in t/2410, text form in t/2153) — the app's one doc-link affordance: a TEXT link, a visible
 * label with the open-window icon after it, that opens a repo doc on GitHub in the system browser. (Name kept for continuity;
 * `DocLink` is exported as a readability alias.) Spec: docs/ux/doc-links.md (Design, t/2152).
 *
 * Accepts either a full `url` or a repo-relative `docPath` (+ optional `anchor`); the latter is built from a single
 * `REPO_BLOB_BASE` constant so callers never hand-assemble URLs and the canonical org is swappable in one place (t/2410).
 *
 * Accessible name = the visible label, then visually hidden text saying where it goes and that it leaves the app
 * ("Debate system overview, opens on GitHub in your browser"). It is built as label + hidden span, not as an `aria-label`
 * that replaces the visible text, so voice control ("click Debate system overview") and Label-in-Name (WCAG 2.5.3) hold.
 * A link without `text` logs and renders nothing: a blank link is worse than none.
 *
 * Activation routes through the bridge (`api.openExternal`) — never shell/window directly — so it works in both the
 * Electron (shell.openExternal) and web (window.open, https-guarded) builds.
 *
 * The `data-theory-link` attribute marks the link for the app-level F1 hotkey (see useTheoryLinkHotkey), which activates
 * the nearest instance. Doc links show in Simple and Advanced view alike (t/2151 reverses the t/2867 gate): a link shows
 * wherever the surface it sits on shows.
 */

import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useIsOtherTopic } from '../../hooks/useOfferedTools';
import './TheoryLink.css';
import { WithOpenWindowIcon } from './OpenWindowIcon';

/** Canonical GitHub repo for doc links — single source of truth (t/2410, TL-confirmed org). */
const REPO_BLOB_BASE = 'https://github.com/AI-Rosetta-Stone/ai-triad-research/blob/main';

/** Build a GitHub blob URL from a repo-relative doc path (+ optional anchor). */
export function buildDocUrl(docPath: string, anchor?: string): string {
  return `${REPO_BLOB_BASE}/${docPath}${anchor ? `#${anchor}` : ''}`;
}

/**
 * Humanize a doc filename into a Title-Cased display name (t/2410).
 * Accepts a full URL or a repo-relative path; takes the last segment, drops the
 * `#anchor` and `.md`, and turns `-`/`_` separators into Title-Cased words.
 * e.g. `docs/debate-system-overview.md` → `"Debate System Overview"`.
 * (Acronyms like `ai` → `Ai` are acceptable for v1 — no current doc hits this.)
 */
export function humanizeDocName(source: string): string {
  const segment = source.split('#')[0].split('/').pop() ?? '';
  const stem = segment.replace(/\.md$/i, '');
  return stem
    .split(/[-_.]+/) // dot included so multi-dot stems (e.g. v2.migration-notes) title-case fully (t/2410#2)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

interface TheoryLinkBaseProps {
  /** The visible label (required): name what the reader gets, sentence case, no "Help:" prefix (spec section 6). */
  text: string;
  /** `--text-xs` instead of `--text-sm`, for a dense table or diagnostics panel. */
  compact?: boolean;
  /** Extra class(es) for inline positioning by consumers — appended to the base class. */
  className?: string;
}

/** Exactly one of `url` or `docPath` must be supplied (discriminated union). */
export type TheoryLinkProps =
  | (TheoryLinkBaseProps & { url: string; docPath?: never; anchor?: never })
  | (TheoryLinkBaseProps & { docPath: string; anchor?: string; url?: never });

export function TheoryLink(props: TheoryLinkProps) {
  const { text, compact, className } = props;
  // t/2814 (Design, t/2584#49): a topic other than the default does not show links to this repository's AI-topic documents. The rule is here because every doc link in the app is this component.
  const otherTopic = useIsOtherTopic();
  if (otherTopic) return null;

  // Runtime guard (t/2410): exactly one of `url` / `docPath`. The discriminated union
  // catches static callers; this catches spread / `as any` / JS-caller bypasses — record a
  // diagnostic and no-op rather than silently opening the repo root (neither) or dropping
  // docPath+anchor (both).
  if ((props.url != null) === (props.docPath != null)) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'theory-link',
      level: 'error',
      message: 'TheoryLink requires exactly one of `url` or `docPath`',
      error: { name: 'InvalidTheoryLinkProps', message: `url=${props.url != null} docPath=${props.docPath != null}`, stack: new Error().stack },
    });
    return null;
  }
  // t/2153: a doc link without its visible label is a defect, not a blank link.
  if (!text || !text.trim()) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'theory-link',
      level: 'error',
      message: 'TheoryLink requires a non-empty `text` label',
      error: { name: 'InvalidTheoryLinkProps', message: `docPath=${props.docPath ?? ''} url=${props.url ?? ''}`, stack: new Error().stack },
    });
    return null;
  }

  const targetUrl = props.url ?? buildDocUrl(props.docPath ?? '', props.anchor);

  const handleOpen = (e: { preventDefault: () => void }) => {
    e.preventDefault(); // the bridge opens it (system browser in the desktop app, a new tab on the web), never the webview itself
    void api.openExternal(targetUrl).catch((err) => {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'theory-link',
        level: 'error',
        message: 'Failed to open doc link externally',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
  };

  return (
    <a
      href={targetUrl}
      className={`theory-link${compact ? ' theory-link-compact' : ''}${className ? ` ${className}` : ''}`}
      data-theory-link
      title="Opens on GitHub in your browser"
      rel="noopener noreferrer"
      onClick={handleOpen}
      onAuxClick={handleOpen}
    >
      <WithOpenWindowIcon text={text} />
      <span className="theory-link-sr">, opens on GitHub in your browser</span>
    </a>
  );
}

/** Readability alias — same component, clearer name at general doc-link call sites (t/2410). */
export const DocLink = TheoryLink;
