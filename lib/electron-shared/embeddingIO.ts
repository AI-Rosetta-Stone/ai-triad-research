import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { readPackFileSync } from '../topic/packFiles.js';

export interface EmbeddingNode {
  pov: string;
  vector: number[];
  [key: string]: unknown;
}

export interface EmbeddingsFile {
  model: string;
  dimension: number;
  node_count: number;
  nodes: Record<string, EmbeddingNode>;
}

export interface EmbeddingIODeps {
  resolveDataPath: (subPath: string) => string;
  embedScriptPath: string;
  recordError?: (err: unknown) => void;
}

const PYTHON = process.platform === 'win32' ? 'python' : 'python3';
const PYTHON_EMBED_TIMEOUT_MS = 60_000;

/** What tells one version of a file from another without reading it; null when there is no file (t/3709). */
export function fileStamp(filePath: string): string | null {
  const stat = fs.statSync(filePath, { throwIfNoEntry: false });
  return stat ? `${stat.mtimeMs}:${stat.size}` : null;
}

export function createEmbeddingIO(deps: EmbeddingIODeps) {
  let cache: EmbeddingsFile | null = null;
  let cachePath: string | null = null;
  /** The stamp of the file the cache holds. */
  let cacheStamp: string | null = null;

  function getEmbeddingsPath(): string {
    return path.join(deps.resolveDataPath('taxonomy/Origin'), 'embeddings.json');
  }

  function loadEmbeddingsFile(): EmbeddingsFile | null {
    const filePath = getEmbeddingsPath();
    if (cache && cachePath === filePath) return cache;
    try {
      const stamp = fileStamp(filePath); // before the read: a write in between then shows as a different stamp
      // A topic's file, so read through the safe path (t/3288): a link out of the data folder is refused.
      const bytes = readPackFileSync(deps.resolveDataPath('.'), 'taxonomy/Origin/embeddings.json');
      if (bytes === null) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${filePath}'`), { code: 'ENOENT' });
      const raw = bytes.toString('utf-8');
      cache = JSON.parse(raw) as EmbeddingsFile;
      cachePath = filePath;
      cacheStamp = stamp;
      console.log(`[embeddings] Loaded ${cache.node_count} local embeddings (${cache.dimension}d)`);
      return cache;
      // eslint-disable-next-line local/require-warn-on-degraded-catch-return -- observable, not silent: the null fallback records via the injected recordError(err) seam AND console.warn. electron-shared is dependency-injected shared code and cannot use getGlobalRecorder/log.* (the transports the rule recognizes) — recordError IS its structured-logging seam (t/3224 Phase A).
    } catch (err) {
      deps.recordError?.(err);
      console.warn('[embeddings] Could not load embeddings.json:', err);
      return null;
    }
  }

  function computeQueryViaLocalPython(text: string): Promise<number[]> {
    return new Promise((resolve, reject) => {
      execFile(
        PYTHON,
        [deps.embedScriptPath, 'encode', text],
        { timeout: PYTHON_EMBED_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) {
            // A timeout kills the child with no Python traceback, so err.message alone reads as an
            // unexplained "Command failed" — name the kill/signal/exit code so it's diagnosable.
            const how = err.killed
              ? `killed (signal ${err.signal ?? 'unknown'}) — likely the ${PYTHON_EMBED_TIMEOUT_MS / 1000}s timeout; each call cold-loads the model`
              : `exit code ${err.code ?? 'unknown'}`;
            reject(new Error(`Python embed failed: ${how}: ${err.message}\n${stderr}`));
            return;
          }
          try {
            const vector = JSON.parse(stdout) as number[];
            if (!Array.isArray(vector) || vector.length === 0) {
              reject(new Error('Python embed returned empty vector'));
              return;
            }
            resolve(vector);
          } catch (parseErr) {
            deps.recordError?.(parseErr);
            reject(new Error(`Failed to parse Python output: ${parseErr}`));
          }
        },
      );
    });
  }

  function invalidateCache(): void {
    cache = null;
    cachePath = null;
  }

  /**
   * Put just-written entries into the cache, so the next read needn't re-parse the file (t/3709). Never loads.
   * `before` and `after` are the file's stamps around the write: a cache that holds some other version than
   * `before` is dropped instead, since patching it would leave another writer's changes out.
   */
  function applyEntries(filePath: string, nodes: Record<string, EmbeddingNode>, before: string | null, after: string | null): void {
    if (!cache || cachePath === null || path.resolve(cachePath) !== path.resolve(filePath)) return;
    if (cacheStamp !== before) { invalidateCache(); return; }
    Object.assign(cache.nodes, nodes);
    cache.node_count = Object.keys(cache.nodes).length;
    cacheStamp = after;
  }

  return { getEmbeddingsPath, loadEmbeddingsFile, computeQueryViaLocalPython, invalidateCache, applyEntries };
}
