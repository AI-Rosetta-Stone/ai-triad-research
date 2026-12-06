// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1406 (PI D-44): the retired 'policyAlignment' panel redirects to the Policy Dashboard's Alignment section and logs a WARN.

import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

const { record, dashboard } = vi.hoisted(() => ({ record: vi.fn(), dashboard: vi.fn((_props: { section?: string }) => null as unknown) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../analysis/PolicyDashboard', () => ({ PolicyDashboard: (p: { section?: string }) => { dashboard(p); return <div data-testid="policy-dashboard" />; } }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));

import { ToolbarPaneRenderer } from './ToolbarPaneRenderer';
import { POLICY_ALIGNMENT_SECTION_ID } from '../analysis/PolicyAlignmentSection';
import { NAV_ITEMS } from '../../data/navConfig';

describe('retired Policy Alignment panel (t/1406)', () => {
  it('renders the dashboard on the Alignment section and records a warn', () => {
    const { getByTestId } = render(<ToolbarPaneRenderer panel="policyAlignment" />);
    expect(getByTestId('policy-dashboard')).toBeTruthy();
    expect(dashboard.mock.calls[0][0].section).toBe(POLICY_ALIGNMENT_SECTION_ID);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ component: 'toolbar-pane-renderer', level: 'warn' }));
  });

  it('the plain dashboard panel passes no section and logs nothing', () => {
    record.mockClear(); dashboard.mockClear();
    render(<ToolbarPaneRenderer panel="policyDashboard" />);
    expect(dashboard.mock.calls[0][0].section).toBeUndefined();
    expect(record).not.toHaveBeenCalled();
  });

  it('is gone from the nav, while Possible Fallacies stays', () => {
    const ids = NAV_ITEMS.map(i => i.id);
    expect(ids).not.toContain('policyAlignment');
    expect(ids).toContain('fallacy');
  });
});
