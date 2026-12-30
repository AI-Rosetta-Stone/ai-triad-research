// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1695 (parent t/1692; Design docs/ux/entity-more-info-link.md): the one "More info: {label}" link on an entity card and in the
// entity detail, chosen by Shared Lib's moreInfoRef (valid http/https only). Nothing renders when there is no valid ref.
// Desktop opens through the scheme-checked bridge openExternal, never a renderer navigation; the web build is a plain
// <a target="_blank" rel="noopener noreferrer"> (the web bridge's openExternal has no noopener).

import { moreInfoRef } from '@lib/entities/externalRefs';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './EntityMoreInfo.css';
import { WithOpenWindowIcon } from './OpenWindowIcon';

const LABEL_MAX = 28;

// Same test as @bridge's isElectronMode(). @bridge is not imported statically here: this component renders inside DebateTerm, which
// keeps the whole bridge out of every file that renders a Term (see DebateTerm.tsx), so the bridge loads on first click only.
const isDesktop = (): boolean => typeof window !== 'undefined' && 'electronAPI' in window;

export const PROVENANCE_LABEL = { 'ai-drafted': 'AI-drafted', 'human-edited': 'Human-edited', 'human-authored': 'Human-authored' } as const;
export const PROVENANCE_TITLE = {
  'ai-drafted': 'Written by an AI and not yet reviewed',
  'human-edited': 'Drafted by an AI and edited by a person',
  'human-authored': 'Written by a person',
} as const;

export function EntityMoreInfo({ entity }: { entity: { external_refs?: unknown } }) {
  const ref = moreInfoRef(entity);
  if (!ref) return null;
  let host = '';
  try { host = new URL(ref.url).hostname; } catch (err) {
    // moreInfoRef already parsed this url, so this is unreachable; the link still renders, only without the hostname title.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'entity-more-info', level: 'warn', message: 'More info url did not parse after moreInfoRef accepted it', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  const shown = ref.label.length > LABEL_MAX ? `${ref.label.slice(0, LABEL_MAX - 1)}…` : ref.label;
  const desktop = isDesktop();
  const name = `More info: ${ref.label}, ${desktop ? 'opens in your browser' : 'opens in a new tab'}`;
  const text = <WithOpenWindowIcon text={`More info: ${shown}`} />;
  const title = host ? `Opens ${host}` : undefined;
  if (!desktop) {
    return (
      <a className="entity-more-info" href={ref.url} target="_blank" rel="noopener noreferrer" aria-label={name} title={title}>{text}</a>
    );
  }
  return (
    <button
      type="button"
      className="entity-more-info"
      aria-label={name}
      title={title}
      onClick={() => {
        void import('@bridge').then(({ api }) => api.openExternal(ref.url)).catch((err: unknown) => {
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'entity-more-info', level: 'error',
            message: 'Failed to open the entity More info link',
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
        });
      }}
    >{text}</button>
  );
}

/** The one line under an AI-drafted description (Design §3), so a reader sees what the text is before the link that lets them check it. */
export function AiDraftNote() {
  return <span className="entity-ai-note">Written by an AI and not yet reviewed.</span>;
}
