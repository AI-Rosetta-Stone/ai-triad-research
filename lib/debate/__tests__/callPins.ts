// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Shared parts of the characterization tests that pin a long function by what it does: stand-ins for the modules it
 * calls, which note each call in order, and a comparison that shows only what one case changes from the base case.
 */

import { vi } from 'vitest';
import { FlightRecorder, getGlobalRecorder, setGlobalRecorder } from '../../flight-recorder/index.js';

/** The notes of the current run, the scripted answers by name, and short names for large objects that keep turning up. */
export const pins = { log: [] as string[], script: {} as Record<string, any>, named: new Map<unknown, string>() };

export const show = (value: unknown): string => JSON.stringify(value, (_k, v) => {
  if (v === undefined) return '(undefined)';
  if (typeof v === 'number' && !Number.isFinite(v)) return `(${v})`;
  if (typeof v === 'function') return '(function)';
  if (pins.named.has(v)) return `(${pins.named.get(v)})`;
  if (v?.hasPackLayout) return `(camps ${v.id})`;
  if (v instanceof Map) return { map: [...v] };
  if (v instanceof Set) return { set: [...v] };
  return v;
}) ?? '(undefined)';

export const errorText = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

/** The scripted answer: a value, or a function of the arguments. An Error is thrown instead. */
export function answer(name: string, ...args: unknown[]): any {
  const scripted = pins.script[name];
  const value = typeof scripted === 'function' ? scripted(...args) : scripted;
  if (value instanceof Error) throw value;
  return value;
}

/** A stand-in that notes its call and gives the scripted answer. */
export const stand = (name: string) => (...args: unknown[]) => {
  pins.log.push(`CALL ${name} ${args.map(show).join(' | ')}`);
  return answer(name, ...args);
};

/** The named exports of a module, each as a stand-in. */
export const stands = (...names: string[]) => Object.fromEntries(names.map(name => [name, stand(name)]));

const START = '2026-06-01T12:00:00.000Z';
export const restartClock = () => vi.setSystemTime(new Date(START));
export const later = (ms = 250) => vi.setSystemTime(Date.now() + ms);

/** Fake the clock, and note log records and console output, until the returned function is called. */
export function watchOutput(): () => void {
  const recorder = getGlobalRecorder();
  vi.useFakeTimers({ toFake: ['Date'] });
  restartClock();
  const quiet = new FlightRecorder({ capacity: 50 });
  vi.spyOn(quiet, 'record').mockImplementation(((e: Record<string, any>) => { pins.log.push(`RECORD ${show(e.error ? { ...e, error: { ...e.error, stack: typeof e.error.stack } } : e)}`); }) as never);
  setGlobalRecorder(quiet);
  const note = (kind: string) => (...args: unknown[]) => { pins.log.push(`${kind} ${args.map(a => (typeof a === 'string' ? a : errorText(a))).join(' ')}`); };
  vi.spyOn(console, 'warn').mockImplementation(note('CONSOLE'));
  vi.spyOn(console, 'log').mockImplementation(note('CONSOLE-LOG'));
  return () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setGlobalRecorder(recorder as never);
  };
}

/** What a line is about: its first two words. */
const topic = (line: string): string => line.split(' ').slice(0, 2).join(' ');

/** The parts of a line that changed, each as `@piece before[old => new]`, by the longest run of pieces both lines share. */
function changedPart(was: string, now: string): string {
  const cut = (line: string) => line.split(/(?<=[,{}[\]|])/);
  const [a, b] = [cut(was), cut(now)];
  const shared = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) shared[i][j] = a[i] === b[j] ? shared[i + 1][j + 1] + 1 : Math.max(shared[i + 1][j], shared[i][j + 1]);
  const parts: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    const [oldFrom, newFrom] = [i, j];
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && shared[i + 1][j] >= shared[i][j + 1])) i++; else j++;
    }
    parts.push(`@${oldFrom} ${a[oldFrom - 1] ?? ''}[${a.slice(oldFrom, i).join('')} => ${b.slice(newFrom, j).join('')}]`);
  }
  return `~ ${topic(was)} ${parts.join(' … ')}`;
}

/** Lines only one side has, in order; a gone and a new line about the same thing show only the part that changed. A gone line is cut short: the base case shows it whole. */
export function difference(base: string[], lines: string[]): string {
  const only = (a: string[], b: string[]) => { const rest = [...b]; return a.filter(line => { const i = rest.indexOf(line); if (i < 0) return true; rest.splice(i, 1); return false; }); };
  const gone = only(base, lines);
  const now = only(lines, base).map(line => {
    const i = gone.findIndex(g => topic(g) === topic(line));
    return i < 0 ? `+ ${line}` : changedPart(gone.splice(i, 1)[0], line);
  });
  const order = base.filter(l => lines.includes(l)).join('\n') === lines.filter(l => base.includes(l)).join('\n') ? [] : ['! the shared lines come in another order'];
  return [...order, ...gone.map(l => `- ${l.slice(0, 70)}`), ...now].join('\n') || '(nothing changes)';
}
