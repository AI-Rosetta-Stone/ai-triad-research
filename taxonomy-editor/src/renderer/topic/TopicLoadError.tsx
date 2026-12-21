// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { EntryTopicError } from './entryTopic';
import './TopicLoadError.css';

const COPY: Record<EntryTopicError, { title: string; body: string }> = {
  unknown: { title: 'This topic does not exist', body: 'Check the topic id in the address, or go back to the default topic.' },
  unavailable: { title: 'This topic is unavailable', body: 'The topic could not be loaded right now. Try again later.' },
  load: { title: 'The topic could not be loaded', body: 'Check your connection and try again. No other topic is substituted for this page.' },
};

export function TopicLoadError({ error }: { error: EntryTopicError }) {
  const copy = COPY[error];
  return (
    <main className="topic-load-error" role="alert">
      <h1>{copy.title}</h1>
      <p>{copy.body}</p>
      <div className="topic-load-error-actions">
        {error === 'unknown'
          ? <a className="btn btn-primary" href="/">Back to the default topic</a>
          : <button className="btn btn-primary" type="button" onClick={() => window.location.reload()}>Try again</button>}
      </div>
    </main>
  );
}
