// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2791 (Design): the guest notice says the visitor's work is lost, so a topic that offers reading only (no tool that saves anything) does not show it; a topic that offers a tool does.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ user: 'anon-123', anonymous: true, idp: 'anonymous' }) }));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: vi.fn().mockResolvedValue(null) }));
vi.mock('../../hooks/useSettingsDialog', () => ({ useSettingsDialog: (sel: (s: { open: () => void }) => unknown) => sel({ open: () => {} }) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
const offered = vi.hoisted(() => ({ value: 'all' as 'all' | string[] | undefined }));
vi.mock('../../hooks/useOfferedTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useOfferedTools')>()),
  useOfferedTools: () => ({ tools: offered.value, ready: true }),
}));

const { AnonymousBanner } = await import('./AnonymousBanner');

describe('AnonymousBanner under a topic that offers reading only (t/2791)', () => {
  beforeEach(() => { vi.stubEnv('VITE_TARGET', 'web'); localStorage.clear(); sessionStorage.clear(); });

  it('shows nothing for a reading-only topic', () => {
    offered.value = [];
    expect(render(<AnonymousBanner />).container.innerHTML).toBe('');
  });

  it('still shows for a topic that offers a tool, for every tool, and for no tools list at all', () => {
    for (const tools of [['chat'], 'all', undefined] as const) {
      offered.value = tools as 'all' | string[] | undefined;
      const { container, unmount } = render(<AnonymousBanner />);
      expect(container.innerHTML, JSON.stringify(tools)).not.toBe('');
      unmount();
    }
  });
});
