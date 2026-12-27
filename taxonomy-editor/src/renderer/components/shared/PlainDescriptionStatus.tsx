// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3561: where an idea's plain description stands (waiting for a save, being written, failed, missing), and the person's
// button to write all the missing ones in the open topic.

import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { missingPlainDescriptions, requestPlainDescriptions, usePlainDescriptionStore, type PlainJob } from '../../utils/plainDescriptionQueue';
import './PlainDescriptionStatus.css';

/** For the Regenerate button: whether this one is being written, and the press that writes it. */
export function usePlainRegenerate(nodeId: string): { writing: boolean; regenerate: () => void } {
  const writing = usePlainDescriptionStore(s => s.jobs[nodeId]?.state === 'queued');
  return { writing, regenerate: () => { void requestPlainDescriptions(useTaxonomyStore.getState, [nodeId]); } };
}

function statusLine(job: PlainJob | undefined, missing: boolean): string | null {
  if (job?.state === 'queued') return 'Writing the plain version…';
  if (job?.state === 'failed') return `Couldn’t write the plain version. ${job.reason ?? ''} Press Regenerate to try again.`;
  if (!missing) return null;
  return job?.state === 'waiting' ? 'A new plain version is written when you save.' : 'No plain version yet.';
}

interface PlainDescriptionStatusProps {
  nodeId: string;
  plainDescription: string | null | undefined;
  /** False beside the full text: only the removed-by-hand notice shows there. */
  showState: boolean;
}

function useStatus({ nodeId, plainDescription, showState }: PlainDescriptionStatusProps) {
  const job = usePlainDescriptionStore(s => s.jobs[nodeId]);
  const stillToWrite = usePlainDescriptionStore(s => Object.values(s.jobs).filter(j => j.state === 'queued').length);
  const missing = !plainDescription;
  const line = showState ? statusLine(job, missing) : null;
  const offerAll = showState && missing && job?.state !== 'waiting' && stillToWrite === 0;
  const missingCount = useTaxonomyStore(s => (offerAll ? missingPlainDescriptions(s).length : 0));
  return { line, missingCount, failed: job?.state === 'failed', removed: !!job?.replacedHandWritten, stillToWrite: showState ? stillToWrite : 0 };
}

/** The removed-by-hand notice beside the full text, where the edit that removes it is made. */
export function RemovedPlainNotice({ node, mode, readOnly }: { node: { id: string; plain_description?: string | null }; mode: 'formal' | 'plain'; readOnly?: boolean }) {
  if (readOnly || mode !== 'formal') return null;
  return <PlainDescriptionStatus nodeId={node.id} plainDescription={node.plain_description} showState={false} />;
}

/** Nothing to show for a reader who can't edit: they see the full text in place of a missing plain one. */
export function PlainDescriptionStatus(props: PlainDescriptionStatusProps) {
  const { line, missingCount, failed, removed, stillToWrite } = useStatus(props);
  if (!line && !removed) return null;
  return (
    <div className="plain-status" role="status">
      {removed && <p>The full text changed, so the plain version fixed by hand was removed.</p>}
      {line && <p className={failed ? 'plain-status-failed' : undefined}>{line}</p>}
      {stillToWrite > 1 && <p>{stillToWrite} plain versions still to write.</p>}
      {missingCount > 1 && (
        <button
          type="button"
          className="plain-status-all"
          onClick={() => { void requestPlainDescriptions(useTaxonomyStore.getState, missingPlainDescriptions(useTaxonomyStore.getState())); }}
        >
          Write all {missingCount} missing plain versions
        </button>
      )}
    </div>
  );
}
