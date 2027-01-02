// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3991 (Design t/3989#2): the ideas a draft turn cited, grouped Beliefs, Desires and Intentions, each in its own words.
// A draft turn saves the ids only, with no note on how each applies, so the idea's description is what is shown.

import type { TranscriptEntry } from '@lib/debate/types';
import { loadedNodes } from './pastEdit/pastEditData';
import { getPolicyAction, resolvePolRef } from './utils';

const GROUPS = ['Beliefs', 'Desires', 'Intentions', 'Other ideas'] as const;

const groupOf = (nodeId: string): (typeof GROUPS)[number] =>
  GROUPS.find(g => nodeId.split('-')[1] === g.toLowerCase()) ?? 'Other ideas';

export const NO_IDEAS = 'This answer cited none of the reader’s ideas.';

export function DraftWhy({ entry }: { entry: TranscriptEntry }) {
  const nodes = loadedNodes();
  const policies = entry.policy_refs ?? [];
  if (entry.taxonomy_refs.length === 0 && policies.length === 0) return <p className="ds-aside">{NO_IDEAS}</p>;
  const ideas = entry.taxonomy_refs.map(({ node_id: id }) => {
    const node = nodes.get(id);
    return { id, group: groupOf(id), said: node ? node.plain_description || node.description || node.label : `An idea no longer in the taxonomy (${id}).` };
  });
  return (
    <div className="debate-statement-content prose ds-why">
      {GROUPS.filter(g => ideas.some(i => i.group === g)).map(group => (
        <section key={group} aria-label={group}>
          <h5 className="ds-label">{group}</h5>
          {ideas.filter(i => i.group === group).map(i => <p key={i.id}>{i.said}</p>)}
        </section>
      ))}
      {policies.length > 0 && (
        <section aria-label="Policy actions">
          <h5 className="ds-label">Policy actions</h5>
          {policies.map((ref, i) => <p key={i}>{getPolicyAction(resolvePolRef(ref).id)}</p>)}
        </section>
      )}
    </div>
  );
}
