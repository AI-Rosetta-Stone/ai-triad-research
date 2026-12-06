// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1405 (D-44): Policy Alignment is now a section of the Policy Dashboard (PolicyAlignmentSection). This frame
// stays only so the old Other Tools entry keeps working until Rosetta Stone redirects it (t/1406); delete it, its
// CSS and its test once nothing imports it.

import { useMemo } from 'react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { PolicyAlignmentSection, buildSharedPolicies } from './PolicyAlignmentSection';
import './PolicyAlignmentPanel.css';

export function PolicyAlignmentPanel() {
  const {
    accelerationist, safetyist, skeptic, situations,
    policyRegistry, setToolbarPanel,
  } = useTaxonomyStore();

  const policies = useMemo(
    () => buildSharedPolicies({ accelerationist, safetyist, skeptic, situations }, policyRegistry),
    [accelerationist, safetyist, skeptic, situations, policyRegistry],
  );

  return (
    <div className="policy-alignment-panel">
      <div className="policy-alignment-header">
        <span className="policy-alignment-title">Policy Alignment</span>
        <button className="btn btn-ghost btn-sm" onClick={() => setToolbarPanel(null)}>Close</button>
      </div>
      <div className="policy-alignment-panel-body">
        <PolicyAlignmentSection policies={policies} />
      </div>
    </div>
  );
}
