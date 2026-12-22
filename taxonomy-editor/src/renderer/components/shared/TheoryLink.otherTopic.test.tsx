// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2814 (Design, t/2584#49 point 2): under a topic other than the default one the links to this repository's AI-topic documents are not shown. The rule lives in TheoryLink (and its
// DocLink alias) because every doc link in the app is that component. It fails closed on a topic page (hidden until the config says the page's topic is the default).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: { openExternal: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
const cfg = vi.hoisted(() => ({ topic: undefined as undefined | { id: string; isDefault: boolean; tools: 'all' | string[] }, initialized: true }));
vi.mock('../../lib/clientConfig', () => ({
  getClientConfig: () => ({ topic: cfg.topic }),
  isClientConfigInitialized: () => cfg.initialized,
  onClientConfigRefresh: () => () => {},
}));
const page = vi.hoisted(() => ({ topic: null as string | null }));
vi.mock('../../lib/siteAddress', () => ({ pageTopic: () => page.topic }));

const { TheoryLink, DocLink } = await import('./TheoryLink');

const link = () => document.querySelector('a[data-theory-link]');

describe('TheoryLink under another topic (t/2814)', () => {
  beforeEach(() => { vi.stubEnv('VITE_TARGET', 'web'); cfg.topic = undefined; cfg.initialized = true; page.topic = null; });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("shows on the default topic's own address and on the desktop app", () => {
    render(<TheoryLink docPath="docs/debate-system-overview.md" text="Debate system overview" />);
    expect(link()).not.toBeNull();
    vi.stubEnv('VITE_TARGET', 'electron');
    page.topic = 'orchard-trade';
    const { unmount } = render(<DocLink docPath="docs/x.md" text="Another doc" />);
    expect(document.querySelectorAll('a[data-theory-link]').length).toBe(2);
    unmount();
  });

  it('is not drawn under a topic other than the default (both names of the component)', () => {
    page.topic = 'orchard-trade';
    cfg.topic = { id: 'orchard-trade', isDefault: false, tools: [] };
    render(<><TheoryLink docPath="docs/a.md" text="A" /><DocLink url="https://example.org/x" text="B" /></>);
    expect(link()).toBeNull();
  });

  it('shows under /t/<default id>/, where the config says the topic is the default', () => {
    page.topic = 'ai-policy';
    cfg.topic = { id: 'ai-policy', isDefault: true, tools: 'all' };
    render(<TheoryLink docPath="docs/a.md" text="A" />);
    expect(link()).not.toBeNull();
  });

  it('fails closed on a topic page: hidden while the config has not answered, and when it answers without a topic', () => {
    page.topic = 'ai-policy';
    cfg.initialized = false;
    render(<TheoryLink docPath="docs/a.md" text="A" />);
    expect(link()).toBeNull();
    cfg.initialized = true;
    cfg.topic = undefined;
    render(<TheoryLink docPath="docs/b.md" text="B" />);
    expect(link()).toBeNull();
  });
});
