// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 (docs/ux/new-topic-flow.md 4): the cost of a paid step, asked before its button is pressed. Nothing is written and no model is called.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TopicCallPlan, TopicCommandName } from '../../../shared/topicSetupContract';
import { money } from './setupSteps';

const total = (plans: TopicCallPlan[]): TopicCallPlan => plans.reduce((sum, p) => ({
  ...sum, calls: sum.calls + p.calls, costUsdLow: sum.costUsdLow + p.costUsdLow, costUsdHigh: sum.costUsdHigh + p.costUsdHigh,
}));

const ALL = [{}];

export function CostNote({ command, note, runs = ALL }: { command: TopicCommandName; note?: string; /** Each run's parameters, when a press runs the command more than once. */ runs?: Record<string, unknown>[] }) {
  const [plan, setPlan] = useState<TopicCallPlan | null>(null);
  const asked = JSON.stringify(runs);
  useEffect(() => {
    let live = true;
    const each = JSON.parse(asked) as Record<string, unknown>[];
    void Promise.all(each.map(async params => api.planTopicCommand({ runId: crypto.randomUUID(), command, params }))).then(
      outcomes => {
        const plans = outcomes.flatMap(o => (o.ok ? [o.plan] : []));
        if (live) setPlan(plans.length === each.length ? total(plans) : null);
      },
      (err: unknown) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'warn', message: `Could not price ${command}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); },
    );
    return () => { live = false; };
  }, [command, asked]);
  return plan ? <p className="topic-status-note">{plan.calls} calls, about {money(plan.costUsdLow)} to {money(plan.costUsdHigh)}.{note ? ` ${note}` : ''}</p> : null;
}
