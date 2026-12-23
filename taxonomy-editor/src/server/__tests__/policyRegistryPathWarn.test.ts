// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2875 (Quality p/17#542): the policy-registry legacy-name fallback is logged; a manifest that names its policy file is not.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ warns: [] as Array<Record<string, unknown>> }));
vi.mock('../logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../logger.js')>();
  const api = { ...actual.log.api, warn: (o: Record<string, unknown>) => { h.warns.push(o); } };
  return { ...actual, log: { ...actual.log, api } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import path from 'path';
import { policyRegistryPath } from '../routes/policyRegistry.js';
import { setDefaultTopicLayout, resetDefaultTopicLayoutForTests } from '../storage/defaultTopicLayout.js';
import { getDataRoot } from '../config.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

const TAX = 'taxonomy/Origin';
const layout = (policyFile: string | undefined): TopicContext => ({
  packRoot: getDataRoot(), taxonomyDir: TAX, resolve: (rel: string) => `${getDataRoot()}/${rel}`, policyActionsFile: () => policyFile,
}) as unknown as TopicContext;

beforeEach(() => { h.warns.length = 0; });
afterEach(() => { resetDefaultTopicLayoutForTests(); });

describe('policyRegistryPath (t/2875)', () => {
  it('a manifest that names no policy file reads the legacy name and says so in a WARN', () => {
    setDefaultTopicLayout(layout(undefined));
    expect(policyRegistryPath('/data/taxonomy/Origin')).toBe(path.join('/data/taxonomy/Origin', 'policy_actions.json'));
    expect(h.warns.map((w) => w.reason)).toEqual(['legacy_name_fallback']);
  });
  it('a manifest that names its policy file is read at that name, with no WARN', () => {
    setDefaultTopicLayout(layout(`${getDataRoot()}/${TAX}/partner_policy.json`));
    expect(policyRegistryPath('/data/taxonomy/Origin')).toBe(path.join('/data/taxonomy/Origin', 'partner_policy.json'));
    expect(h.warns).toEqual([]);
  });
  it('with no layout (desktop, tests) the legacy name is the rule, and no WARN', () => {
    expect(policyRegistryPath('/data/taxonomy/Origin')).toBe(path.join('/data/taxonomy/Origin', 'policy_actions.json'));
    expect(h.warns).toEqual([]);
  });
});
