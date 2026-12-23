// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * AIModelShareCard (t/2874) — top models by cost share for the selected period.
 * Each row is a toggle: clicking a model filters the Session Explorer to that
 * model's ai.call events (detail.model, per analyticsEmitter.trackAICall).
 * Data is the server-aggregated aiCost.byModel (t/892) — no new endpoint.
 */

import type { AICostAggregate } from './AnalyticsDashboard';
import './analyticsCards.css';

const TOP_MODELS = 5;

function fmtUsd(n: number): string { return `$${n.toFixed(n < 1 ? 4 : 2)}`; }

export function AIModelShareCard({ aiCost, modelFilter, onSelectModel }: {
  aiCost?: AICostAggregate;
  modelFilter: string | null;
  onSelectModel: (model: string) => void;
}) {
  if (!aiCost || aiCost.calls === 0) {
    return (
      <div className="analytics-card">
        <div className="analytics-card-label">Top Models</div>
        <div className="analytics-card-empty">No AI calls in this period</div>
      </div>
    );
  }

  const total = aiCost.costUsd;
  const sorted = Object.entries(aiCost.byModel)
    .sort(([ka, a], [kb, b]) => b.costUsd - a.costUsd || ka.localeCompare(kb));
  const top = sorted.slice(0, TOP_MODELS);
  const rest = sorted.slice(TOP_MODELS);
  const restCost = rest.reduce((sum, [, b]) => sum + b.costUsd, 0);
  const shareOf = (cost: number) => (total > 0 ? (cost / total) * 100 : 0);

  return (
    <div className="analytics-card">
      <div className="analytics-card-label" title="Share of AI spend — click a model to filter the Session Explorer to its events">Top Models</div>
      <div className="analytics-card-rows">
        {top.map(([m, b]) => {
          const share = shareOf(b.costUsd);
          const active = modelFilter === m;
          return (
            <button
              key={m}
              type="button"
              className="analytics-model-row"
              aria-pressed={active}
              title={active
                ? `Clear the model filter (${m === 'unknown' ? 'untagged calls' : m})`
                : /* t/2902: name the actual scope — the Explorer shows the selected session */
                  `Show ${m === 'unknown' ? 'untagged calls' : m} in the Session Explorer (selected session)`}
              onClick={() => onSelectModel(m)}
            >
              <span className="analytics-model-name" title={m}>{m}</span>
              <span className="analytics-model-track">
                <span
                  className="analytics-model-fill"
                  /* eslint-disable-next-line local/no-inline-style -- dynamic: bar width is the model's share of total spend */
                  style={{ width: `${share}%` }}
                />
              </span>
              <span className="analytics-model-share">{share.toFixed(1)}%</span>
              <span className="analytics-model-cost">{fmtUsd(b.costUsd)}</span>
            </button>
          );
        })}
        {rest.length > 0 && (
          <div className="analytics-model-row analytics-model-other" title={`${rest.length} models below the top ${TOP_MODELS}`}>
            <span className="analytics-model-name">Other ({rest.length} model{rest.length === 1 ? '' : 's'})</span>
            <span className="analytics-model-track" />
            <span className="analytics-model-share">{shareOf(restCost).toFixed(1)}%</span>
            <span className="analytics-model-cost">{fmtUsd(restCost)}</span>
          </div>
        )}
      </div>
    </div>
  );
}