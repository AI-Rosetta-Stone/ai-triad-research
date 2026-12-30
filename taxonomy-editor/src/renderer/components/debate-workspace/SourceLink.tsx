// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1857 (Design docs/ux/debate-generated-title.md §3.5): the heading's one 'Source: {host}' link to the debate's source URL (http or https only; the caller
// checks). Desktop opens through the scheme-checked bridge openExternal, never a renderer navigation; the web build is a plain new-tab link with noopener.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { WithOpenWindowIcon } from '../shared/OpenWindowIcon';

// Same test as @bridge's isElectronMode(); @bridge is loaded on the first click only.
const isDesktop = (): boolean => typeof window !== 'undefined' && 'electronAPI' in window;

export function SourceLink({ host, url }: { host: string; url: string }) {
  const desktop = isDesktop();
  const name = `Source: ${host} (opens in ${desktop ? 'your browser' : 'a new window'})`;
  const body = <WithOpenWindowIcon text={`Source: ${host}`} />;
  if (!desktop) {
    return <a className="debate-hdr-source-link" href={url} target="_blank" rel="noopener noreferrer" aria-label={name} title={url}>{body}</a>;
  }
  return (
    <button
      type="button"
      className="debate-hdr-source-link"
      aria-label={name}
      title={url}
      onClick={() => {
        void import('@bridge').then(({ api }) => api.openExternal(url)).catch((err: unknown) => {
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'debate-header', level: 'error', message: 'Failed to open the debate Source link',
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
        });
      }}
    >{body}</button>
  );
}
