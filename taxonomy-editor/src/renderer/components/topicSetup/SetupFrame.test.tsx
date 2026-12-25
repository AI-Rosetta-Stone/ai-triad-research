// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import type { SetupFlow } from './setupTypes';
import type { TopicStepResult, TopicProgressMessage } from '../../../shared/topicSetupContract';

const h = vi.hoisted(() => ({ run: vi.fn(), cancel: vi.fn(), progress: null as null | ((m: unknown) => void) }));
vi.mock('@bridge', () => ({
  api: {
    runTopicCommand: h.run,
    cancelTopicCommand: h.cancel,
    onTopicCommandProgress: (cb: (m: unknown) => void) => { h.progress = cb; return () => { h.progress = null; }; },
  },
}));

import { SetupFrame } from './SetupFrame';
import { StepStatusPanel } from './StepStatusPanel';
import { useTopicStep, __resetTopicRunsForTests } from './useTopicStep';
import { currentStage, spentUsd, stepStates } from './setupSteps';

const approved = { state: 'approved', approved: { by: 'P', at: '2026-01-01T00:00:00Z' }, calls: 3, costUsd: 0.2 };
const flow = { schemaVersion: 1, revision: 1, budgetUsd: 5, flagged: [], stages: { '1': approved, '2': { state: 'in_progress', calls: 1, costUsd: 0.14 } } } as unknown as SetupFlow;

const result = (over: Partial<TopicStepResult>): TopicStepResult => ({ command: 'Find-TopicCamp', status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [], ...over });
const error = (code: string) => ({ code, goal: 'Write the perspectives', problem: 'The AI provider refused the request.', location: 'x', nextSteps: ['Try later.'] }) as TopicStepResult['error'];
const actions = () => ({ onCancel: vi.fn(), onRetry: vi.fn(), onRaiseBudget: vi.fn(), onStop: vi.fn(), onOpenSettings: vi.fn() });
const panel = (r: TopicStepResult, a = actions()) => { render(<StepStatusPanel running={false} progress={{}} result={r} actions={a} />); return a; };

describe('the setup stepper (t/3193)', () => {
  it('reads each step from flow.json', () => {
    expect(stepStates(flow)).toEqual(['approved', 'current', 'later', 'later', 'later']);
    expect(stepStates(null)).toEqual(['current', 'later', 'later', 'later', 'later']);
    expect(currentStage(flow)).toBe('2');
    expect(spentUsd(flow)).toBeCloseTo(0.34);
  });

  it('shows the step, the money, and lets only reached steps be opened', () => {
    const onOpenStep = vi.fn();
    const onPress = vi.fn();
    render(<SetupFrame flow={flow} stage="2" purpose="Pick the parts." onOpenStep={onOpenStep} onLeave={vi.fn()} primary={{ label: 'Approve and continue', disabled: false, onPress }}>body</SetupFrame>);
    expect(screen.getByRole('heading', { name: 'Step 2 of 5: Sub-topics' })).toBeInTheDocument();
    expect(screen.getByText('Spent so far $0.34 of $5.00')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Perspectives/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Frame the topic/ }));
    expect(onOpenStep).toHaveBeenCalledWith('1');
    fireEvent.click(screen.getByRole('button', { name: 'Approve and continue' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('the step states (t/3193)', () => {
  it('a budget stop offers a higher budget, and refuses one that is not higher', () => {
    const a = panel(result({ status: 'BudgetStop', budgetUsd: 5, projectedUsd: 5.4 }));
    expect(screen.getByText('This step would take the total to about $5.40. Your budget is $5.00.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raise budget' }));
    expect(a.onRaiseBudget).toHaveBeenCalledWith(6);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } });
    expect(screen.getByRole('button', { name: 'Raise budget' })).toBeDisabled();
  });

  it('a failure says what was kept and offers another try', () => {
    const a = panel(result({ error: error('ProviderRefused'), done: ['perspective 1'], remaining: ['perspective 2'] }));
    expect(screen.getByText('Kept: perspective 1. Not done: perspective 2.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(a.onRetry).toHaveBeenCalled();
  });

  it('a missing key sends the person to Settings', () => {
    const a = panel(result({ error: error('NoKey') }));
    fireEvent.click(screen.getByRole('button', { name: 'Enter a key in Settings' }));
    expect(a.onOpenSettings).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('a finished step shows nothing', () => {
    const { container } = render(<StepStatusPanel running={false} progress={{}} result={result({ status: 'Completed' })} actions={actions()} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('useTopicStep (t/3193)', () => {
  beforeEach(() => { __resetTopicRunsForTests(); h.run.mockReset(); h.cancel.mockReset(); });

  it('follows its own run only, cancels it, and takes no second run meanwhile', async () => {
    let finish!: (r: TopicStepResult) => void;
    h.run.mockImplementation(() => new Promise<TopicStepResult>(r => { finish = r; }));
    const { result: hook } = renderHook(() => useTopicStep('test'));
    act(() => { void hook.current.run('Find-TopicCamp', {}); });
    const runId = h.run.mock.calls[0][0].runId as string;
    const call = (id: string, n: number): TopicProgressMessage => ({ runId: id, progress: { event: 'call', n, of: 3, part: 'camps' } });
    act(() => { h.progress!(call('someone-else', 2)); });
    expect(hook.current.progress).toEqual({});
    act(() => { h.progress!(call(runId, 2)); });
    expect(hook.current.progress).toEqual({ call: 2, of: 3, part: 'camps' });
    await act(async () => { expect(await hook.current.run('Find-TopicCamp', {})).toBeNull(); });
    expect(h.run).toHaveBeenCalledTimes(1);
    act(() => { hook.current.cancel(); });
    expect(h.cancel).toHaveBeenCalledWith(runId);
    await act(async () => { finish(result({ status: 'Cancelled' })); });
    expect(hook.current.running).toBe(false);
    expect(hook.current.result?.status).toBe('Cancelled');
  });

  it('turns a broken bridge into a failed step', async () => {
    h.run.mockRejectedValue(new Error('no handler'));
    const { result: hook } = renderHook(() => useTopicStep('test'));
    await act(async () => { await hook.current.run('Test-TopicIssue', {}); });
    expect(hook.current.result).toMatchObject({ status: 'Failed', error: { problem: 'The app could not run this step.' } });
  });
});
