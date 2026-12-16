// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { siteAddress, topicOfPath, readPageTopic, DEFAULT_SITE_ADDRESS_SETTINGS } from './siteAddress';

const isCode = (fn: () => unknown, code: string) => { try { fn(); } catch (e) { return (e as { code?: string }).code === code; } return false; };

describe('topicOfPath', () => {
  it('reads the id after /t/, with or without a deeper path', () => {
    expect(topicOfPath('/t/energy-policy/')).toBe('energy-policy');
    expect(topicOfPath('/t/energy-policy')).toBe('energy-policy');
    expect(topicOfPath('/t/energy-policy/debate/abc')).toBe('energy-policy');
  });
  it('no prefix is null (the default topic): /, /api/x, /t, /tx/y, /terms', () => {
    for (const p of ['/', '/api/debates', '/t', '/tx/y', '/terms', '/debate/t/energy-policy']) expect(topicOfPath(p)).toBeNull();
  });
  it('a /t/ address with a bad id throws and never falls back to the default', () => {
    for (const p of ['/t/', '/t//x', '/t/Energy/', '/t/ab/', '/t/api/', '/t/constructor/', '/t/con/', '/t/-bad-/', '/t/' + 'a'.repeat(41) + '/']) {
      expect(isCode(() => topicOfPath(p), 'page_topic_invalid'), p).toBe(true);
    }
  });
});

describe('readPageTopic: the build kind decides', () => {
  it('web reads the address', () => { expect(readPageTopic('/t/energy-policy/', 'web')).toBe('energy-policy'); });
  it('desktop never reads it, even when a file path holds /t/ (criterion 7), and never throws', () => {
    expect(readPageTopic('/t/energy-policy/index.html', 'desktop')).toBeNull();
    expect(readPageTopic('/t/BAD/index.html', 'desktop')).toBeNull();
  });
});

describe('siteAddress', () => {
  it('no topic: the path as is', () => { expect(siteAddress(null, '/api/debates')).toBe('/api/debates'); });
  it('a topic gets its prefix; a query string and fragment pass through', () => {
    expect(siteAddress('energy-policy', '/api/debates?x=1#f')).toBe('/t/energy-policy/api/debates?x=1#f');
    expect(siteAddress('energy-policy', '/')).toBe('/t/energy-policy/');
  });
  it('the default topic is unprefixed while the setting says so, and prefixed when it flips (criterion 9)', () => {
    const s = { defaultTopicId: 'ai-policy', defaultTopicPrefixed: false };
    expect(siteAddress('ai-policy', '/api/x', s)).toBe('/api/x');
    expect(siteAddress('energy-policy', '/api/x', s)).toBe('/t/energy-policy/api/x');
    expect(siteAddress('ai-policy', '/api/x', { ...s, defaultTopicPrefixed: true })).toBe('/t/ai-policy/api/x');
  });
  it('without a known default (before the client config says), a named topic is prefixed', () => {
    expect(siteAddress('ai-policy', '/api/x', DEFAULT_SITE_ADDRESS_SETTINGS)).toBe('/t/ai-policy/api/x');
  });
  it('rejects a bad topic id and a path that is relative, protocol-relative or already a topic address', () => {
    expect(isCode(() => siteAddress('Bad', '/x'), 'topic_id_invalid')).toBe(true);
    expect(isCode(() => siteAddress('constructor', '/x'), 'topic_id_invalid')).toBe(true);
    for (const p of ['x', '//evil.example/x', '/t/energy-policy/x', '/t', '']) expect(isCode(() => siteAddress('energy-policy', p), 'site_address_path_invalid'), p).toBe(true);
  });
});

describe('pageTopic: read once, at first use', () => {
  it('the web build reads the page address once and keeps it; the desktop build always answers null', async () => {
    const { vi } = await import('vitest');
    const mod = await import('./siteAddress');
    vi.stubEnv('VITE_TARGET', 'web');
    window.history.pushState({}, '', '/t/energy-policy/');
    mod.__resetPageTopicForTests();
    expect(mod.pageTopic()).toBe('energy-policy');
    window.history.pushState({}, '', '/');
    expect(mod.pageTopic()).toBe('energy-policy'); // kept: a topic switch is a full page load
    vi.stubEnv('VITE_TARGET', 'desktop');
    window.history.pushState({}, '', '/t/energy-policy/');
    mod.__resetPageTopicForTests();
    expect(mod.pageTopic()).toBeNull();
    mod.__resetPageTopicForTests();
    vi.unstubAllEnvs();
    window.history.pushState({}, '', '/');
  });
});
