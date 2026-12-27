// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The byte format of embeddings.json (t/1686). The registry (lib/data-formats/file-writers.json) names the
// canonical writer scripts/embed_taxonomy.py: json.dumps(obj, indent=2, ensure_ascii=False) + "\n", with floats
// printed by Python's repr (1.0 stays "1.0", 1e-05 is "1e-05"). JSON.stringify prints 1.0 as "1" and 1e-5 as
// "0.00001", so a desktop rewrite changed bytes the data repo's diff then carried. This module writes the same
// bytes as Python, and keeps an existing entry when a fresh vector is the same to embed_taxonomy.py's own
// _same_entry tolerance (1e-6), so an update touches only entries that really changed.

import type { EmbeddingsFile } from '../../../lib/electron-shared/embeddingIO.js';

/** embed_taxonomy.py _same_entry's atol. */
export const SAME_ENTRY_ATOL = 1e-6;

/** Python's repr(float) for a finite number. Throws on NaN/Infinity (Python's json would write non-JSON tokens). */
export function pyFloat(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`embeddings.json cannot hold a non-finite number (${String(n)})`);
  if (n === 0) return Object.is(n, -0) ? '-0.0' : '0.0';
  const [mant, expText] = n.toExponential().split('e'); // shortest digits that round-trip, like repr
  const sign = mant.startsWith('-') ? '-' : '';
  const digits = mant.replace('-', '').replace('.', '');
  const e = Number(expText);
  const decpt = e + 1;
  if (decpt <= -4 || decpt > 16) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    const es = Math.abs(e).toString().padStart(2, '0');
    return `${sign}${m}e${e < 0 ? '-' : '+'}${es}`;
  }
  if (decpt <= 0) return `${sign}0.${'0'.repeat(-decpt)}${digits}`;
  if (digits.length <= decpt) return `${sign}${digits}${'0'.repeat(decpt - digits.length)}.0`;
  return `${sign}${digits.slice(0, decpt)}.${digits.slice(decpt)}`;
}

const FLOAT_ARRAYS = new Set(['vector', 'exclusion_vector']);

/**
 * Serialises like json.dumps(indent=2, ensure_ascii=False) + "\n". A JS number cannot say whether the file held
 * 1 or 1.0, so the float positions are named: the vectors and field_weights. Every other number is an integer
 * (dimension, node_count).
 */
export function serializeEmbeddingsFile(data: EmbeddingsFile): string {
  const out: string[] = [];
  const write = (value: unknown, indent: string, floatCtx: boolean, key?: string): void => {
    if (value === null || value === undefined) { out.push('null'); return; }
    if (typeof value === 'number') {
      out.push(floatCtx || !Number.isInteger(value) ? pyFloat(value) : String(value));
      return;
    }
    if (typeof value === 'string' || typeof value === 'boolean') { out.push(JSON.stringify(value)); return; }
    const inner = indent + '  ';
    if (Array.isArray(value)) {
      if (value.length === 0) { out.push('[]'); return; }
      const ctx = floatCtx || (key !== undefined && FLOAT_ARRAYS.has(key));
      out.push('[\n');
      value.forEach((v, i) => {
        out.push(inner);
        write(v, inner, ctx);
        out.push(i < value.length - 1 ? ',\n' : '\n');
      });
      out.push(indent, ']');
      return;
    }
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) { out.push('{}'); return; }
    out.push('{\n');
    entries.forEach(([k, v], i) => {
      out.push(inner, JSON.stringify(k), ': ');
      write(v, inner, floatCtx || k === 'field_weights', k);
      out.push(i < entries.length - 1 ? ',\n' : '\n');
    });
    out.push(indent, '}');
  };
  write(data, '', false);
  out.push('\n');
  return out.join('');
}

interface EntryLike { pov?: string; vector?: number[]; exclusion_vector?: number[] | null; degenerate?: boolean }

function sameVector(a: number[] | null | undefined, b: number[] | null | undefined): boolean {
  if ((a == null) !== (b == null)) return false;
  if (a == null || b == null) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!(Math.abs(a[i] - b[i]) <= SAME_ENTRY_ATOL)) return false;
  return true;
}

/** embed_taxonomy.py _same_entry: same pov and degenerate flag, and each vector present in both or neither and equal within 1e-6. */
export function sameEntry(oldEntry: EntryLike, fresh: EntryLike): boolean {
  if (oldEntry.pov !== fresh.pov || Boolean(oldEntry.degenerate) !== Boolean(fresh.degenerate)) return false;
  return sameVector(oldEntry.vector, fresh.vector) && sameVector(oldEntry.exclusion_vector, fresh.exclusion_vector);
}

/**
 * Merges fresh vectors into `data` (dimension-validated). `written` is every requested node whose vector is now
 * current; `changed` counts the entries actually replaced: a stored entry the fresh one equals to 1e-6 is kept
 * (embed_taxonomy.py's _same_entry), because the runtimes differ by float noise and rewriting it would put a
 * diff line on every unchanged node (t/1686).
 */
export function mergeFreshVectors(
  data: EmbeddingsFile,
  nodes: { id: string; pov: string }[],
  vectors: Record<string, number[]>,
  exclVectors: Record<string, number[]>,
): { written: Set<string>; changed: number } {
  const expectedDim = data.dimension || 384;
  const written = new Set<string>();
  let changed = 0;
  for (const node of nodes) {
    const vec = vectors[node.id];
    if (!vec) continue;
    if (vec.length !== expectedDim) {
      console.warn(`[embeddings] Dimension mismatch for ${node.id}: got ${vec.length}, expected ${expectedDim} — skipping`);
      continue;
    }
    const exclVec = exclVectors[node.id];
    if (exclVec && exclVec.length !== expectedDim) {
      console.warn(`[embeddings] Exclusion dimension mismatch for ${node.id}: got ${exclVec.length}, expected ${expectedDim} — skipping exclusion`);
    }
    const fresh = { pov: node.pov, vector: vec, exclusion_vector: (exclVec && exclVec.length === expectedDim) ? exclVec : null };
    const existing = data.nodes[node.id];
    if (!(existing && sameEntry(existing, fresh))) {
      data.nodes[node.id] = fresh;
      changed++;
    }
    written.add(node.id);
  }
  return { written, changed };
}
