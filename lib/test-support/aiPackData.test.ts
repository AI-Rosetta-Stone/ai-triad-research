// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/2803: the three arms of describeAiPack (data present, absent and skipped, absent and strict) and the setting's values, against a fake data root.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { AI_PACK_MARKER, REQUIRE_DATA_ENV, describeAiPack, findAiData, requireAiData, type SuiteApi } from './aiPackData.js';

let withData: string;
let withoutData: string;
beforeAll(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aipack-'));
  withData = path.join(base, 'data');
  withoutData = path.join(base, 'empty');
  fs.mkdirSync(path.dirname(path.join(withData, AI_PACK_MARKER)), { recursive: true });
  fs.writeFileSync(path.join(withData, AI_PACK_MARKER), '{}');
  fs.mkdirSync(withoutData, { recursive: true });
});
afterAll(() => { fs.rmSync(path.dirname(withData), { recursive: true, force: true }); });

function recorder(): { api: SuiteApi; calls: string[]; tests: Map<string, () => void> } {
  const calls: string[] = [];
  const tests = new Map<string, () => void>();
  const describeFn = Object.assign((n: string, fn: () => void) => { calls.push(`describe:${n}`); fn(); }, { skip: (n: string, fn: () => void) => { calls.push(`skip:${n}`); fn(); } });
  return { api: { describe: describeFn, it: (n, fn) => { tests.set(n, fn); } }, calls, tests };
}
const env = (extra: Record<string, string> = {}) => ({ ...extra }) as NodeJS.ProcessEnv;

describe('requireAiData: the setting', () => {
  it('unset, empty and 0 are off; 1 is on; anything else is an error', () => {
    expect([env(), env({ [REQUIRE_DATA_ENV]: '' }), env({ [REQUIRE_DATA_ENV]: '0' })].map((e) => requireAiData(e))).toEqual([false, false, false]);
    expect(requireAiData(env({ [REQUIRE_DATA_ENV]: '1' }))).toBe(true);
    for (const bad of ['true', 'yes', '2', 'on']) expect(() => requireAiData(env({ [REQUIRE_DATA_ENV]: bad }))).toThrow(ActionableError);
  });
});

describe('findAiData', () => {
  it('has data when the resolved root holds the marker file, and says where it looked when not', () => {
    expect(findAiData({ env: env({ AI_TRIAD_DATA_ROOT: withData }) })).toEqual({ available: true, root: path.resolve(withData) });
    const none = findAiData({ env: env({ AI_TRIAD_DATA_ROOT: withoutData }) });
    expect(none.available).toBe(false);
    if (!none.available) { expect(none.reason).toContain('accelerationist.json'); expect(none.reason).toContain(path.resolve(withoutData)); }
  });
});

describe('describeAiPack: the three arms', () => {
  it('with data: the suite is registered and its body gets the root', () => {
    const r = recorder();
    let seen = '';
    describeAiPack('real data', (root) => { seen = root; }, { env: env({ AI_TRIAD_DATA_ROOT: withData }), api: r.api });
    expect(r.calls).toEqual(['describe:real data']);
    expect(seen).toBe(path.resolve(withData));
  });
  it('without data and without the setting: skipped with a reason that names the mark and the root, and the body never runs', () => {
    const r = recorder();
    let ran = false;
    describeAiPack('real data', () => { ran = true; }, { env: env({ AI_TRIAD_DATA_ROOT: withoutData }), api: r.api });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatch(/^skip:real data \[\*\.aipack\.test\.ts skipped: no .*accelerationist\.json under /);
    expect(r.calls[0]).toContain(path.resolve(withoutData));
    expect(ran).toBe(false);
  });
  it('without data and with AI_TRIAD_REQUIRE_DATA=1: one test that throws an ActionableError naming the root and the setting', () => {
    const r = recorder();
    describeAiPack('real data', () => undefined, { env: env({ AI_TRIAD_DATA_ROOT: withoutData, [REQUIRE_DATA_ENV]: '1' }), api: r.api });
    expect(r.calls).toEqual(['describe:real data']);
    const test = [...r.tests.entries()][0];
    expect(test[0]).toContain(REQUIRE_DATA_ENV);
    expect(test[1]).toThrow(ActionableError);
    try { test[1](); } catch (e) { expect((e as ActionableError).code).toBe('ai_data_required'); expect((e as ActionableError).problem).toContain(path.resolve(withoutData)); }
  });
  it('a typo in the setting is an error, not an off switch', () => {
    expect(() => describeAiPack('x', () => undefined, { env: env({ AI_TRIAD_DATA_ROOT: withoutData, [REQUIRE_DATA_ENV]: 'true' }), api: recorder().api })).toThrow(ActionableError);
  });
});
