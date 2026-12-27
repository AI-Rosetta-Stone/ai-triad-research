// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3539 (D-291): the document a conflict instance quotes, read from its public source card. Not the source index (`discoverSources`): the site answers a guest
// with an empty one, so every instance would say no link is stored.

import { useRef } from 'react';
import { SourceOneLiner, useSeen, useSourceCard } from '../debate-workspace/SourceCardDetails';
import { DocumentAction } from '../analysis/DocumentAction';

/** An instance that came from a debate (`debate:<id>`) or a placeholder (`_seed`) quotes no document. */
const NOT_A_DOCUMENT = /^(debate:|_)/;

function CardAction({ docId }: { docId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { state, retry } = useSourceCard(docId, useSeen(ref)); // only once on screen: a conflict has many instances and the route is rate limited
  return (
    <div className="cd-evidence-doc-action" ref={ref}>
      {state.status === 'ready'
        ? <DocumentAction source={{ id: docId, title: state.card?.title, url: state.card?.url, authors: state.card?.authors }} />
        : <SourceOneLiner state={state} retry={retry} />}
    </div>
  );
}

export function InstanceDocumentAction({ docId }: { docId: string }) {
  if (!docId || NOT_A_DOCUMENT.test(docId)) return null;
  return <CardAction key={docId} docId={docId} />;
}
