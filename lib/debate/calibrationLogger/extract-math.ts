// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** Small pure steps shared by the metrics in ./extract.ts (t/3654): ratios, means, rounding and counts, with null for "nothing to measure". */

export function valueOr<T>(value: T | null | undefined, fallback: T): T;
export function valueOr<T, F>(value: T | null | undefined, fallback: F): T | F {
  return value ?? fallback;
}

export function lastOf<T>(items: readonly T[] | undefined): T | undefined {
  return items && items.length > 0 ? items[items.length - 1] : undefined;
}

export function nonEmptyOrNull<T>(items: T[] | null | undefined): T[] | null {
  return items && items.length > 0 ? items : null;
}

export function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

export function ratioOrNull(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

export function ratioOrZero(part: number, whole: number): number {
  return whole > 0 ? part / whole : 0;
}

export function meanOrNull(values: readonly number[]): number | null {
  return ratioOrNull(sum(values), values.length);
}

export function round3(value: number | null): number | null {
  return value != null ? Math.round(value * 1000) / 1000 : null;
}

export function round2(value: number | null): number | null {
  return value != null ? Math.round(value * 100) / 100 : null;
}

export function round3Each(values: Record<string, number> | null): Record<string, number> | null {
  return values && Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
}

/** How many of the values are each of the keys; any other value is not counted. */
export function tally<K extends string>(keys: readonly K[], values: readonly unknown[]): Record<K, number> {
  const counts = Object.fromEntries(keys.map(k => [k, 0])) as Record<K, number>;
  for (const value of values) {
    const key = keys.find(k => k === value);
    if (key) counts[key]++;
  }
  return counts;
}

export function addAll(target: Set<string>, ids: Iterable<string> | undefined): void {
  for (const id of ids ?? []) target.add(id);
}
