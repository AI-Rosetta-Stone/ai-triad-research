// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

import { describe, it, expect } from 'vitest';
import { createPolicyIdResolver, isRetiredPolicy } from './mergedPolicies.js';

const merged = (id: string, into?: string) => ({ id, status: 'merged', merged_into: into });

describe('isRetiredPolicy', () => {
  it.each(['merged', 'superseded', 'archived'])('retires %s', (status) => {
    expect(isRetiredPolicy({ status })).toBe(true);
  });
  it('keeps active and unstated', () => {
    expect(isRetiredPolicy({ status: 'active' })).toBe(false);
    expect(isRetiredPolicy({})).toBe(false);
  });
});

describe('createPolicyIdResolver', () => {
  const resolve = createPolicyIdResolver([
    { id: 'pol-1', status: 'active' },
    merged('pol-2', 'pol-1'),
    merged('pol-3', 'pol-2'),
    merged('pol-4', 'pol-5'),
    merged('pol-5', 'pol-4'),
    merged('pol-6', 'pol-6'),
    merged('pol-7', 'pol-99'),
    merged('pol-8'),
    { id: 'pol-9', status: 'superseded', merged_into: 'pol-1' },
  ]);

  it('follows a merge and a chain of merges', () => {
    expect(resolve('pol-2')).toBe('pol-1');
    expect(resolve('pol-3')).toBe('pol-1');
  });
  it('leaves a kept, an unlisted and a not-merged id alone', () => {
    expect(resolve('pol-1')).toBe('pol-1');
    expect(resolve('pol-99')).toBe('pol-99');
    expect(resolve('pol-9')).toBe('pol-9');
  });
  it.each(['pol-4', 'pol-6', 'pol-7', 'pol-8'])('keeps %s when its chain is broken', (id) => {
    expect(resolve(id)).toBe(id);
  });
});
