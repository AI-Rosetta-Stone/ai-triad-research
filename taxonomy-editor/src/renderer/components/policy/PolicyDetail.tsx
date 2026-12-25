// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3304: one policy in the Policy Dashboard: its statement, a button that starts a debate on it, and its sources.

import { useEffect, useRef, useState } from 'react';
import { createPolicyIdResolver, isRetiredPolicy } from '@lib/policy/mergedPolicies';
import { topicFromPolicy, type PolicyTopicText } from '@lib/debate/policyTopic';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { campFiles } from '../../hooks/useTaxonomyStore/campFiles';
import { useTopic } from '../../topic/TopicProvider';
import { NewDebateDialog } from '../debate/NewDebateDialog';
import { StakeholderSection } from '../organizations/StakeholderSection';
import { PolicySourcesPanel } from './PolicySourcesPanel';
import './PolicyDetail.css';

const FAILED_LINE = 'A debate can\u2019t be started from this policy.';

/** The "Debate this policy" button and the New Debate window it opens, pre-filled from the policy. */
function DebatePolicyButton({ policyId }: { policyId: string }) {
  const topic = useTopic();
  const [prefill, setPrefill] = useState<PolicyTopicText | null>(null);
  const [failed, setFailed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (prefill) wasOpen.current = true;
    else if (wasOpen.current) { wasOpen.current = false; button.current?.focus({ preventScroll: true }); }
  }, [prefill]);

  const open = () => {
    setFailed(false);
    try {
      const state = useTaxonomyStore.getState();
      const camps = Object.fromEntries(campFiles(state, topic).map(c => [c.key, { nodes: c.file?.nodes ?? [] }]));
      setPrefill(topicFromPolicy(topic, { camps, policyRegistry: state.policyRegistry ?? [] }, policyId));
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'policy-detail', level: 'error', message: `Could not start a debate from ${policyId}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      setFailed(true); // the recorder keeps the full text; the person reads one sentence
    }
  };

  const showDebate = () => {
    useTaxonomyStore.getState().setToolbarPanel(null);
    useTaxonomyStore.getState().setActiveTab('debate');
  };

  return (
    <>
      <button ref={button} type="button" className="btn btn-sm policy-detail-debate" onClick={open}>Debate this policy</button>
      {failed && <div className="policy-detail-error" role="alert">{FAILED_LINE}</div>}
      {prefill && (
        <NewDebateDialog
          initialTopic={prefill.topic}
          initialBackground={prefill.background}
          policyId={prefill.policyId}
          onCreated={showDebate}
          onClose={() => setPrefill(null)}
        />
      )}
    </>
  );
}

export function PolicyDetail({ policyId, onBack }: { policyId: string; onBack: () => void }) {
  const registry = useTaxonomyStore(s => s.policyRegistry);
  // t/3255: a merged id shows the policy it was merged into.
  const id = createPolicyIdResolver(registry ?? [])(policyId);
  const policy = registry?.find(p => p.id === id);
  return (
    <div className="policy-dashboard-section">
      <div className="policy-dashboard-detail-header">
        <h3 className="policy-dashboard-section-title">{policy?.action ?? id} <span className="policy-detail-id">{id}</span></h3>
        <button className="btn btn-ghost btn-sm" onClick={onBack}>Back</button>
      </div>
      {policy && (isRetiredPolicy(policy)
        ? <div className="policy-detail-retired">This policy is retired.</div>
        : <DebatePolicyButton key={id} policyId={id} />)}
      <h4 className="policy-detail-subheading">Sources</h4>
      <PolicySourcesPanel policyId={id} />
      <StakeholderSection nodeId={id} queryType="policy" />
    </div>
  );
}
