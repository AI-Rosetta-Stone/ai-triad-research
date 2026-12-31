// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3938: on a draft debate, a reflection writer from another company is not asked at all.
import { describe, expect, it, vi } from 'vitest';
import { writeReflection } from '../shared/reflectionModel';

const rule = vi.hoisted(() => ({ may: false }));
vi.mock('../../../bridge/draftConfinement', async importOriginal => ({ ...await importOriginal<object>(), draftMayCall: () => rule.may }));

describe('writeReflection on a draft', () => {
  const run = async () => {
    const generate = vi.fn().mockResolvedValue({ text: 'written' });
    const out = await writeReflection('own-model', generate, 'd1', 'other-model');
    return { out, asked: generate.mock.calls.map(c => c[0]) };
  };

  it('goes straight to the debate model, and says which model was left out', async () => {
    rule.may = false;
    const { out, asked } = await run();
    expect(asked).toEqual(['own-model']);
    expect(out.unavailable_model).toBe('other-model');
  });

  it('asks the writer when the draft allows its company', async () => {
    rule.may = true;
    expect((await run()).asked).toEqual(['other-model']);
  });
});
