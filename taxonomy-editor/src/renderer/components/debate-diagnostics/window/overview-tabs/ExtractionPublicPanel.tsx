// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/1835: the Extraction item on a public debate. It reads `extraction_trace_public` (ids, counts and statuses only,
 *  t/1832#10) and `extraction_summary`; prompt sizes, timings and model details are not published. */

import React from 'react';
import '../../../analysis/ExtractionTimelinePanel.css';
import type { DebateSession } from '../../../../types/debate';
import { publicExtractionTraces, type PublicExtractionTrace } from '../publicProjection';
import { useCampFacts } from '../../camps';

const pct = (v: number) => `${Math.round(v * 100)}%`;

function topReject(t: PublicExtractionTrace): string {
  const top = Object.entries(t.rejection_reasons ?? {}).sort((a, b) => b[1] - a[1])[0];
  return top ? `${top[0]} (${top[1]})` : '—';
}

function delta(t: PublicExtractionTrace): string {
  if (t.an_node_count_before === undefined || t.an_node_count_after === undefined) return '—';
  const d = t.an_node_count_after - t.an_node_count_before;
  return d > 0 ? `+${d}` : String(d);
}

export function ExtractionPublicPanel({ debate }: { debate: DebateSession }) {
  const camps = useCampFacts();
  const traces = publicExtractionTraces(debate);
  const summary = debate.extraction_summary;
  const index = new Map(debate.transcript.map((e, i) => [e.id, i + 1] as const));
  return (
    <div className="etl-panel" data-extraction="public">
      {summary?.plateau_detected && (
        <div className="etl-plateau-alert"><strong className="etl-red">⚠ Extraction plateau detected.</strong> No new argument-network nodes were added in the later turns.</div>
      )}
      {summary && (
        <p className="ovr-intro">
          {summary.total_accepted} of {summary.total_proposed} proposed claims accepted ({pct(summary.acceptance_rate)})
          across {summary.total_turns} turns; {summary.total_rejected} rejected.
          {typeof summary.unattributed_claim_ratio === 'number' && <> {pct(summary.unattributed_claim_ratio)} of accepted claims have no taxonomy attribution.</>}
        </p>
      )}
      <table className="etl-table">
        <thead>
          <tr>
            <th className="etl-th-num">Stmt</th><th className="etl-th">Speaker</th><th className="etl-th">Status</th>
            <th className="etl-th-num">Resp (chars)</th><th className="etl-th">Trunc?</th>
            <th className="etl-th-num">Prop</th><th className="etl-th-num">Acc</th><th className="etl-th-num">Argument-network Δ</th>
            <th className="etl-th">Top reject</th><th className="etl-th-num">Max overlap</th>
          </tr>
        </thead>
        <tbody>
          {traces.map(t => (
            <tr key={t.entry_id}>
              <td className="etl-td-num">{index.has(t.entry_id) ? `S${index.get(t.entry_id)}` : t.entry_id}</td>
              <td className="etl-td">{camps.speakerLabel(t.speaker)}</td>
              <td className="etl-td">{t.status}</td>
              <td className="etl-td-num">{t.response_chars}</td>
              <td className="etl-td">{t.response_truncated ? '✓' : ''}</td>
              <td className="etl-td-num">{t.candidates_proposed}</td>
              <td className="etl-td-num">{t.candidates_accepted}</td>
              <td className="etl-td-num">{delta(t)}</td>
              <td className="etl-td">{topReject(t)}</td>
              <td className="etl-td-num">{t.max_overlap_vs_existing === undefined ? '—' : pct(t.max_overlap_vs_existing)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ovr-intro">Prompt sizes, timings and per-claim detail are in the desktop app.</p>
    </div>
  );
}
