// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useRef } from 'react';
import type { EntryTopicError } from './entryTopic';
import { isElectronMode } from '@bridge';
import { TopicList } from '../components/topicSwitcher/TopicList';
import './TopicLoadError.css';

const COPY: Record<EntryTopicError, { title: string; body: string }> = {
  unknown: { title: 'This topic does not exist', body: 'Check the topic id in the address, or go back to the default topic.' },
  unavailable: { title: 'This topic is unavailable', body: 'The topic could not be loaded right now. Try again in a moment.' },
  load: { title: 'The topic could not be loaded', body: 'Check your connection and try again. Nothing else is shown in its place.' },
};

/** `detail` is the desktop's reason and file (t/3048); it replaces the web's advice about the connection. `restart`: a reload cannot fix it. */
export function TopicLoadError({ error, detail, restart }: { error: EntryTopicError; detail?: string; restart?: boolean }) {
  const copy = COPY[error];
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }); }, [error]);
  return (
    <main className="topic-load-error">
      <div role="alert">
        <h1 ref={headingRef} tabIndex={-1}>{copy.title}</h1>
        <p className={detail ? 'topic-load-error-detail' : undefined}>{detail ?? copy.body}</p>
      </div>
      <div className="topic-load-error-actions">
        {error === 'unknown'
          ? <a className="btn btn-primary" href="/">Back to the default topic</a>
          // The manifest is read at start, so a reload cannot change it (Design, #8494).
          : restart
            ? <p>Restart the app after fixing it.</p>
            : <button className="btn btn-primary" type="button" onClick={() => window.location.reload()}>Try again</button>}
      </div>
      {/* t/3371: the way back when the topic the app was switched to no longer loads (Quality, p/57#1364). */}
      {isElectronMode() && <TopicList />}
    </main>
  );
}
