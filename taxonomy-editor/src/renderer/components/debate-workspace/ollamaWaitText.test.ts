// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { ollamaWaitLine, waitTimeText } from './ollamaWaitText';

const state = (...loaded: string[]) => ({ target: 'mine:7b', loaded });

describe('ollamaWaitLine (t/3512, Design t/3512#3)', () => {
  it('words the time by size', () => {
    expect([45_000, 130_000, 3_840_000].map(waitTimeText)).toEqual(['45 s', '2 min 10 s', '1 h 4 min']);
  });
  it('names one, two, or the first and a count of the other loaded models', () => {
    expect(ollamaWaitLine(state('a'), 45_000)).toBe('Waiting: the Ollama server has another model loaded, a (45 s so far).');
    expect(ollamaWaitLine(state('a', 'b'), 45_000)).toBe('Waiting: the Ollama server has other models loaded, a and b (45 s so far).');
    expect(ollamaWaitLine(state('a', 'b', 'c'), 45_000)).toBe('Waiting: the Ollama server has other models loaded, a and 2 others (45 s so far).');
  });
  it("says it still waits when the debate's model is among those loaded", () => {
    expect(ollamaWaitLine(state('a', 'mine:7b'), 45_000)).toBe('Still waiting for a reply from mine:7b (45 s so far).');
  });
  it('covers nothing loaded and an unreadable server', () => {
    expect(ollamaWaitLine(state(), 45_000)).toBe("Waiting: the Ollama server hasn't loaded mine:7b yet (45 s so far).");
    expect(ollamaWaitLine(null, 45_000)).toBe('Still waiting for a reply from the Ollama server (45 s so far).');
  });
});
