// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3512: the progress-line words for a long wait on an Ollama server (Design t/3512#3). /api/ps shows what is loaded, not what is being computed, so no line says
// 'busy' or 'working'. Pure: the timing and the read of the server are the caller's.

/** What the server has loaded, and its own name for the debate's model. Null: /api/ps couldn't be read. */
export type OllamaLoaded = { target: string; loaded: readonly string[] } | null;

/** `45 s`, then `2 min 10 s`, then `1 h 4 min`. */
export function waitTimeText(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function othersText(others: readonly string[]): string {
  if (others.length === 1) return `another model loaded, ${others[0]}`;
  if (others.length === 2) return `other models loaded, ${others[0]} and ${others[1]}`;
  return `other models loaded, ${others[0]} and ${others.length - 1} others`;
}

/** The sentence without the time, so a screen reader can be told only when it changes. */
export function ollamaWaitSentence(state: OllamaLoaded): string {
  if (!state) return 'Still waiting for a reply from the Ollama server';
  if (state.loaded.includes(state.target)) return `Still waiting for a reply from ${state.target}`;
  if (state.loaded.length === 0) return `Waiting: the Ollama server hasn't loaded ${state.target} yet`;
  return `Waiting: the Ollama server has ${othersText(state.loaded)}`;
}

export function ollamaWaitLine(state: OllamaLoaded, ms: number): string {
  return `${ollamaWaitSentence(state)} (${waitTimeText(ms)} so far).`;
}
