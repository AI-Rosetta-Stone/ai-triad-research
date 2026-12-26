// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import './VerdictChip.css';

// `caveat` sits between `pass` and `fail`: the core claim holds but the evidence
// found a specific, sourced discrepancy in a detail (fact-check `partially_accurate`).
// Kept visually distinct from `pass` so a substantially-accurate-with-imprecision
// verdict never reads as a clean pass.
// `neutral` carries a verdict word without its colour (an unchecked result, t/3411).
export type Verdict = 'pass' | 'caveat' | 'flag' | 'fail' | 'neutral';

interface VerdictChipProps {
  verdict: Verdict;
  label?: string;
  tooltip?: string;
}

const VERDICT_LABELS: Record<Verdict, string> = {
  pass: 'PASS',
  caveat: 'CAVEAT',
  flag: 'FLAG',
  fail: 'FAIL',
  neutral: 'UNCHECKED',
};

export function VerdictChip({ verdict, label, tooltip }: VerdictChipProps) {
  return (
    <span
      className={`verdict-chip verdict-chip--${verdict}`}
      title={tooltip}
    >
      {label ?? VERDICT_LABELS[verdict]}
    </span>
  );
}

export function mapOutcomeToVerdict(outcome: string): Verdict {
  switch (outcome) {
    case 'pass': return 'pass';
    case 'accept_with_flag': return 'flag';
    case 'retry':
    case 'skipped':
    default: return 'fail';
  }
}
