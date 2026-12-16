// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2343: the established-ground block is added to the established-points context only when the debate option is on.
import { describe, it, expect } from 'vitest';
import { getEstablishedPointsContext } from './context.js';
import type { DebateEngineInternals } from './internals.js';

const engine = (enabled: boolean | undefined, configFlag?: boolean): DebateEngineInternals => ({
  config: { establishedGround: configFlag },
  session: {
    established_ground_enabled: enabled,
    argument_network: {
      nodes: [{ id: 'AN-1', speaker: 'safetyist', text: 'The independent body that can stop the clock' }, { id: 'AN-2', speaker: 'skeptic', text: 'We agree on the body' }],
      edges: [{ source: 'AN-2', target: 'AN-1', type: 'supports' }],
    },
  },
}) as unknown as DebateEngineInternals;

describe('getEstablishedPointsContext with the established ground option', () => {
  it('off (or absent): no ground block, the context is the same as before', () => {
    expect(getEstablishedPointsContext(engine(undefined), 'accelerationist')).not.toContain('GROUND SEVERAL CAMPS');
    expect(getEstablishedPointsContext(engine(false), 'accelerationist')).toBe(getEstablishedPointsContext(engine(undefined), 'accelerationist'));
  });
  it('the CLI config flag turns it on; the session option, when set, wins over it', () => {
    expect(getEstablishedPointsContext(engine(undefined, true), 'accelerationist')).toContain('GROUND SEVERAL CAMPS');
    expect(getEstablishedPointsContext(engine(false, true), 'accelerationist')).not.toContain('GROUND SEVERAL CAMPS');
    expect(getEstablishedPointsContext(engine(undefined, false), 'accelerationist')).not.toContain('GROUND SEVERAL CAMPS');
  });
  it('on: the block follows the established points and names the point by its label', () => {
    const text = getEstablishedPointsContext(engine(true), 'accelerationist');
    expect(text).toContain('GROUND SEVERAL CAMPS HAVE ACCEPTED SO FAR');
    expect(text).toContain('- The independent body that can stop the clock (');
    expect(text.indexOf('POINTS ALREADY ESTABLISHED')).toBeLessThan(text.indexOf('GROUND SEVERAL CAMPS'));
  });
});
