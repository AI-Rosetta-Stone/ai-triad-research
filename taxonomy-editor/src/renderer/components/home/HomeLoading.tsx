// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789 (Design, #8222): a topic page does not know which front page it gets until the config answers, which can take a while on a slow connection. Nothing is drawn for the first
// second (no flash on a fast one); after that one plain line says what is happening. No search field, no cards: a layout drawn now could be the wrong one.

import { useEffect, useState } from 'react';
import { useTopic } from '../../topic/TopicProvider';

const SHOW_AFTER_MS = 1_000;

export function HomeLoading() {
  const topic = useTopic();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="rosetta-tab" aria-busy="true">
      {slow && (
        <main className="rosetta-tab-inner home-main">
          <p role="status" className="rth-muted">Loading {topic.name}...</p>
        </main>
      )}
    </div>
  );
}
