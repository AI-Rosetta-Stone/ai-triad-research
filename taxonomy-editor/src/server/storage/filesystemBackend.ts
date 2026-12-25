// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { logUserFileDelete, type DeleteOptions } from './deleteIntent.js';
import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import type { StorageBackend, WriteIfAbsentResult } from './storageBackend.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { gitBlobSha } from './gitBlobSha.js';
import { isGitSegment } from '../../../../lib/topic/packFiles.js';
import { log } from '../logger.js';

/** t/117: tail of the in-flight conditional-write chain per absolute path. Module-level so
 *  every FilesystemBackend instance in this process shares it. */
const conditionalWriteTails = new Map<string, Promise<unknown>>();

/** t/117: run `fn` after every earlier conditional write to the same path has settled, so a
 *  `baseSha` check and its rename can't interleave with another conditional write in this
 *  process. Does not cover a second process writing the same directory. */
async function serializeConditionalWrite<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(filePath);
  const run = (conditionalWriteTails.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  conditionalWriteTails.set(key, tail);
  try {
    return await run;
  } finally {
    if (conditionalWriteTails.get(key) === tail) conditionalWriteTails.delete(key);
  }
}

/**
 * FilesystemBackend — local disk implementation of StorageBackend.
 *
 * Used by default (Electron + local dev) and in the Azure container when
 * the data volume is mounted.  All methods handle missing files/dirs
 * gracefully (no throws for ENOENT).
 *
 * t/223: Constructor requires root; all file operations are confined
 * to it. A path that resolves outside root (incl. via symlink), or into `.git` (t/3188), throws
 * PATH_OUTSIDE_ROOT.
 */
export class FilesystemBackend implements StorageBackend {
  readonly backendName = 'filesystem';
  private readonly rootSpec: string | (() => string);
  private readonly extraSpec: string[] | (() => Array<string | null | undefined>);

  /** `root` is the data root. `extraRoots` are other configured roots (sources, state) this backend
   *  may read and write. Either may be a getter, so the roots are read per call: a config that is
   *  set or changed after import (env, tests) is still the one enforced. */
  constructor(opts: {
    root: string | (() => string);
    extraRoots?: string[] | (() => Array<string | null | undefined>);
  }) {
    if (!opts?.root) {
      throw new ActionableError({
        goal: 'Confine file access to backend root',
        problem: 'FilesystemBackend was constructed without a root',
        location: 'FilesystemBackend.constructor',
        nextSteps: ['Pass the configured data root: new FilesystemBackend({ root: () => getDataRoot() })'],
        code: 'BACKEND_ROOT_MISSING',
        httpStatus: 500,
      });
    }
    this.rootSpec = opts.root;
    this.extraSpec = opts.extraRoots ?? [];
  }

  /** The allowed roots, absolute. `[0]` is the data root; the rest are extra roots. */
  private roots(): string[] {
    const data = typeof this.rootSpec === 'function' ? this.rootSpec() : this.rootSpec;
    const extra = typeof this.extraSpec === 'function' ? this.extraSpec() : this.extraSpec;
    return [data, ...extra.filter((r): r is string => !!r)].map((r) => path.resolve(r));
  }

  private static isWithin(abs: string, rootAbs: string): boolean {
    const a = process.platform === 'win32' ? abs.toLowerCase() : abs;
    const r = process.platform === 'win32' ? rootAbs.toLowerCase() : rootAbs;
    return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  }

  /** t/3188: a path under `root` that goes through `.git` (the repository's control files: config there can run programs). */
  private static isGitPath(root: string, target: string): boolean {
    return path.relative(root, target).split(path.sep).some(isGitSegment);
  }

  private async realContained(abs: string, realRoot: string, filePath: string): Promise<boolean> {
    // Realpath the deepest existing ancestor so a symlink inside the root can't lead out.
    let probe = abs;
    for (;;) {
      try {
        const real = await fs.realpath(probe);
        return FilesystemBackend.isWithin(real, realRoot) && !FilesystemBackend.isGitPath(realRoot, real);
      } catch (err) {
        const parent = path.dirname(probe);
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === probe) {
          // Fail closed: anything but "does not exist yet" means containment can't be proven.
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'filesystem-backend', level: 'error',
            message: `confine: cannot verify containment of ${filePath}`,
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
          return false;
        }
        probe = parent;
      }
    }
  }

  private async containedIn(abs: string, root: string, filePath: string): Promise<boolean> {
    // A root that doesn't exist yet can't contain a symlink, so only the lexical check applies.
    const realRoot = await fs.realpath(root).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'filesystem-backend', level: 'error',
          message: `confine: realpath(root) failed: ${root}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        return null;
      }
      return undefined;
    });
    if (realRoot === null) return false;
    if (realRoot === undefined) return true;
    return this.realContained(abs, realRoot, filePath);
  }

  /** t/223: resolve `filePath` against the root and refuse (PATH_OUTSIDE_ROOT) anything that
   *  lands outside it, lexically or through a symlink. Runs before any fs call and returns the
   *  absolute path every fs call must use (so relative paths never resolve against the cwd).
   *  Absolute paths inside the root are allowed. */
  private async confine(filePath: string): Promise<string> {
    const roots = this.roots();
    const abs = path.resolve(roots[0], filePath);
    // Judged against the first root that lexically contains the path; a symlink that escapes it fails closed.
    const root = roots.find((r) => FilesystemBackend.isWithin(abs, r));
    // t/3188: refused as written too, so a `.git` that does not exist yet can't be created.
    const ok = root !== undefined && !FilesystemBackend.isGitPath(root, abs) && await this.containedIn(abs, root, filePath);
    if (!ok) {
      throw new ActionableError({
        goal: 'Confine file access to backend root',
        problem: `Path escapes root or enters .git: ${filePath}`,
        location: 'FilesystemBackend.confine',
        nextSteps: ['Use only paths within the backend root, outside its .git folder'],
        code: 'PATH_OUTSIDE_ROOT',
        httpStatus: 400,
      });
    }
    return abs;
  }

  private async renameWithRetry(oldPath: string, newPath: string): Promise<void> {
    const maxRetries = 5;
    for (let i = 0; i <= maxRetries; i++) {
      try {
        await fs.rename(oldPath, newPath);
        return;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if ((code === 'EPERM' || code === 'EACCES') && i < maxRetries) {
          const delayMs = 50 * Math.pow(2, i);
          getGlobalRecorder()?.record({
            type: 'io.retry', component: 'filesystem-backend', level: 'warn',
            message: `rename failed (${code}), retry ${i + 1}/${maxRetries} after ${delayMs}ms`,
            data: { oldPath, newPath, attempt: i + 1, code, delayMs },
          });
          await new Promise(resolve => setTimeout(resolve, delayMs));
          continue;
        }
        throw err;
      }
    }
  }

  async readFile(filePath: string, _opts?: { ref?: string; optional?: boolean; consultOverlayOnPin?: boolean }): Promise<string | null> {
    filePath = await this.confine(filePath);
    try {
      return await fs.readFile(filePath, 'utf-8');
    } catch (err: unknown) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'filesystem-backend',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /**
   * t/4201 (p/775#31): versions local content by its git blob SHA
   * (gitBlobSha) instead of the empty string this backend used to return —
   * returning `''` meant no `ETag`, so no `If-Match`, so every save on a
   * local web server hit the route's mandatory-428 rule. When `opts.baseSha`
   * is supplied, this is a check-then-write precondition: read the current
   * on-disk content, hash it, and compare before writing. It is NOT atomic
   * (another write can land between the read and the rename below) — that's
   * an accepted gap for a single-node local server (Electron/dev), not the
   * concurrent-replica scenario t/4184 closes for GitHubAPIBackend. Direct
   * fileIO callers that omit `baseSha` skip the check entirely, same as
   * GitHubAPIBackend's no-baseSha fallback.
   *
   * t/117: conditional writes to one path are serialized in-process, so two
   * concurrent same-process writers (the share registry's compare-and-swap,
   * two tabs on one local server) can't both pass the check — the second sees
   * the first's content and gets WRITE_CONFLICT. A second process writing the
   * same directory is still unguarded.
   */
  async writeFile(filePath: string, content: string, opts?: { ref?: string; baseSha?: string }): Promise<{ version: string }> {
    filePath = await this.confine(filePath);
    if (opts?.baseSha !== undefined) {
      const baseSha = opts.baseSha;
      return serializeConditionalWrite(filePath, () => this.checkedWrite(filePath, content, baseSha));
    }
    return this.writeUnchecked(filePath, content);
  }

  private async checkedWrite(filePath: string, content: string, baseSha: string): Promise<{ version: string }> {
    const current = await this.readFile(filePath);
    const currentSha = current === null ? '' : gitBlobSha(current);
    if (currentSha !== baseSha) {
      throw new ActionableError({
        goal: `Save ${filePath}`,
        problem: 'The file changed since you loaded it (someone else saved a conflicting change).',
        location: `FilesystemBackend.writeFile(${filePath})`,
        nextSteps: ['Reload the file to see the latest version', 'Re-apply your change and save again'],
        httpStatus: 409,
        code: 'WRITE_CONFLICT',
      });
    }
    return this.writeUnchecked(filePath, content);
  }

  /**
   * t/4216 (t/181): atomic create-only write. The content goes to a unique temp file, which is then
   * hard-linked into place: `link()` fails with EEXIST if the path exists, so creation is atomic
   * across processes (the same O_EXCL guarantee as an `open(..., 'wx')`), and a reader never sees a
   * half-written file. Also joins the t/117 per-path chain, so it serializes with this process's
   * `baseSha` writes. On a filesystem without hard links it falls back to a `'wx'` write (WARN).
   */
  async writeFileIfAbsent(filePath: string, content: string): Promise<WriteIfAbsentResult> {
    filePath = await this.confine(filePath);
    return serializeConditionalWrite(filePath, () => this.createExclusive(filePath, content));
  }

  private async createExclusive(filePath: string, content: string): Promise<WriteIfAbsentResult> {
    const tmpPath = `${filePath}.${randomUUID()}.create-tmp`;
    await this.prepareCreateTemp(filePath, tmpPath, content);
    try {
      await fs.link(tmpPath, filePath);
      return 'created';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return 'exists';
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'ENOSYS') {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'filesystem-backend', level: 'warn',
          message: `writeFileIfAbsent: hard links unsupported (${code}), falling back to an exclusive 'wx' write: ${filePath}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        // await here: a bare return hands back the promise while the finally below is still awaiting the
        // temp-file unlink, and a rejection in that window is reported as unhandled (t/268).
        return await this.createWithExclusiveFlag(filePath, content);
      }
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'filesystem-backend', level: 'error',
        message: `writeFileIfAbsent failed: ${filePath}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw new ActionableError({
        goal: `Create ${filePath} only if absent`,
        problem: `link() failed with ${code ?? 'an unknown error'}: ${String(err)}`,
        location: `FilesystemBackend.writeFileIfAbsent(${filePath})`,
        nextSteps: ['Check the data directory is writable', 'Retry the operation'],
        innerError: err,
      });
    } finally {
      await fs.unlink(tmpPath).catch((err) => {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'filesystem-backend', level: 'warn',
          message: `writeFileIfAbsent: temp file cleanup failed (harmless leftover): ${tmpPath}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      });
    }
  }

  /** t/268 item 2: the directory and temp-file steps of a conditional create. Their errno errors used to
   *  escape raw, with no ActionableError and no recorder event. A temp file left half-written is removed. */
  private async prepareCreateTemp(filePath: string, tmpPath: string, content: string): Promise<void> {
    let step = 'mkdir';
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      step = 'temp-file write';
      await fs.writeFile(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'filesystem-backend', level: 'error',
        message: `writeFileIfAbsent (${step}) failed: ${filePath}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      if (step !== 'mkdir') await this.removePartial(tmpPath, 'temp file');
      throw new ActionableError({
        goal: `Create ${filePath} only if absent`,
        problem: `${step} failed with ${(err as NodeJS.ErrnoException).code ?? 'an unknown error'}: ${String(err)}`,
        location: `FilesystemBackend.writeFileIfAbsent(${filePath})`,
        nextSteps: ['Check the data directory exists, is writable and has free space', 'Retry the operation'],
        innerError: err,
      });
    }
  }

  /** Best-effort removal of a file this call created and could not finish. A failure is logged, not thrown:
   *  the caller is already reporting the original error. */
  private async removePartial(target: string, what: string): Promise<void> {
    await fs.unlink(target).catch((err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      log.storage.warn({ target, err: String(err) }, `could not remove a partial ${what}; a leftover file at the target makes a later create report 'exists' (t/268)`);
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'filesystem-backend', level: 'warn',
        message: `could not remove a partial ${what}: ${target}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
  }

  /** The exclusive-create fallback where hard links are unsupported. t/268 item 1: open and write are
   *  separate steps, so we know whether this call created the file. If the open succeeds and the write
   *  fails partway (ENOSPC), the truncated file is removed; left behind, every later call would report
   *  'exists' for it. If the open itself fails, nothing was created and nothing is removed. */
  private async createWithExclusiveFlag(filePath: string, content: string): Promise<WriteIfAbsentResult> {
    let created = false;
    try {
      const handle = await fs.open(filePath, 'wx');
      created = true;
      try {
        await handle.writeFile(content, 'utf-8');
      } finally {
        await handle.close();
      }
      return 'created';
    } catch (err) {
      if (!created && (err as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
      if (created) await this.removePartial(filePath, 'file');
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'filesystem-backend', level: 'error',
        message: `writeFileIfAbsent ('wx' fallback) failed: ${filePath}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw new ActionableError({
        goal: `Create ${filePath} only if absent`,
        problem: `Exclusive write failed: ${String(err)}`,
        location: `FilesystemBackend.writeFileIfAbsent(${filePath})`,
        nextSteps: ['Check the data directory is writable', 'Retry the operation'],
        innerError: err,
      });
    }
  }

  /** t/3318: write beside the target, then rename over it. `confine` never sees the temporary name, so it is random and
   *  opened exclusively: a link a topic folder planted under a predictable name would otherwise be written through. */
  private async replaceViaTemp(filePath: string, content: string | Buffer): Promise<void> {
    const tmpPath = `${filePath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmpPath, content, { flag: 'wx' });
      await this.renameWithRetry(tmpPath, filePath);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'filesystem-backend', level: 'error', message: `save failed: ${filePath}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      // A random name is never reused, so a failed save must not leave it behind.
      await this.removePartial(tmpPath, 'temp file');
      throw err;
    }
  }

  private async writeUnchecked(filePath: string, content: string): Promise<{ version: string }> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await this.replaceViaTemp(filePath, content);
    return { version: gitBlobSha(content) };
  }

  async listDirectory(dirPath: string): Promise<string[]> {
    dirPath = await this.confine(dirPath);
    try {
      return await fs.readdir(dirPath);
    } catch (err: unknown) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'filesystem-backend',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      // ENOTDIR: path exists but is a file, not a directory
      if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') return [];
      throw err;
    }
  }

  async deleteFile(filePath: string, opts?: DeleteOptions): Promise<void> {
    filePath = await this.confine(filePath);
    try {
      await fs.unlink(filePath);
      logUserFileDelete(path.relative(this.roots()[0]!, filePath).split(path.sep).join('/'), opts);
    } catch (err: unknown) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'filesystem-backend',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
  }

  async fileExists(filePath: string, _opts?: { ref?: string }): Promise<boolean> {
    filePath = await this.confine(filePath);
    try {
      await fs.access(filePath);
      return true;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'filesystem-backend', level: 'warn',
          message: 'fileExists: unexpected error from fs.access, treating file as absent',
          data: { filePath, error: String(err) },
        });
      }
      return false;
    }
  }

  async writeBinaryFile(filePath: string, content: Buffer): Promise<void> {
    filePath = await this.confine(filePath);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await this.replaceViaTemp(filePath, content);
  }

  /** t/4201 (p/775#31): version is the content's git blob SHA (gitBlobSha), the
   *  same hash writeFile's baseSha precondition checks against. */
  async readFileWithVersion(filePath: string, opts?: { ref?: string }): Promise<{ content: string; version: string } | null> {
    const content = await this.readFile(filePath, opts);
    return content === null ? null : { content, version: gitBlobSha(content) };
  }

  /** t/2248: the file's size from its metadata, without reading it. Null when it does not exist. */
  async getBinaryFileSize(filePath: string): Promise<number | null> {
    filePath = await this.confine(filePath);
    try {
      return (await fs.stat(filePath)).size;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'filesystem-backend', level: 'error', message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw err;
    }
  }

  async readBinaryFile(filePath: string, _opts?: { ref?: string }): Promise<Buffer | null> {
    filePath = await this.confine(filePath);
    try {
      return await fs.readFile(filePath);
    } catch (err: unknown) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'filesystem-backend',
        level: 'error',
        message: 'Operation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }
}
