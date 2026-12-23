// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2161 (Phase 6, PR1, the backend containment check; ADR-0004 section 4): a `StorageBackend` wrapper for ONE topic and ONE blob kind. Every path an operation is given is a blob NAME
 * (`<kind>/<topicId>/...`, built by `topicBlobName`), and is re-checked with `assertBlobNameInTopic` BEFORE the inner backend sees it: topic A's backend can never read, write, list, delete
 * or probe `<kind>/B/...`, whatever builds the name (an id that is a prefix of another's, `..`, a backslash, a name one level too short are all refused with `TOPIC_PATH_ESCAPE`).
 * Nothing in the inner backend changes, and nothing here is wired yet: the per-topic registry of t/2173 hands each topic a backend wrapped like this. An optional method the inner backend
 * lacks stays absent here (so `writeFileIfAbsent?.` checks behave as before). A call with a path outside the topic never reaches the inner backend.
 * t/2172 PR3 (Security B3): a blob kind has no branches, so a `ref` option is DROPPED before the inner backend sees it (a ref can never select a pack branch for a blob kind), and a
 * listing is filtered: an entry that is not one plain path segment (an inner backend answering with another name, a `..`, a separator) is dropped with a WARN, never returned.
 */

import type { DeleteOptions } from './deleteIntent.js';
import { assertBlobNameInTopic, plainSegments } from './topicPaths.js';
import { log } from '../logger.js';
import type { TopicBlobKind } from './topicBlobKinds.js';
import type { StorageBackend, WriteIfAbsentResult } from './storageBackend.js';

/** The options without `ref`: a blob kind has no branch to pin (t/2172 PR3, Security B3). */
function noRef<T extends { ref?: string } | undefined>(opts: T): T {
  if (opts === undefined || opts.ref === undefined) return opts;
  const { ref: _ref, ...rest } = opts as { ref?: string };
  void _ref;
  return rest as T;
}

export class TopicContainedBackend implements StorageBackend {
  readonly backendName: string;
  readonly writeFileIfAbsent?: (filePath: string, content: string, opts?: { ref?: string }) => Promise<WriteIfAbsentResult>;
  readonly getBinaryFileSize?: (filePath: string) => Promise<number | null>;
  readonly readFileWithVersion?: StorageBackend['readFileWithVersion'];
  readonly readFilesBatch?: StorageBackend['readFilesBatch'];
  readonly readFileStrict?: (filePath: string) => Promise<string | null>;

  constructor(private readonly inner: StorageBackend, private readonly kind: TopicBlobKind, private readonly topicId: string) {
    this.backendName = `${inner.backendName}+topic`;
    const chk = (p: string): void => assertBlobNameInTopic(p, this.kind, this.topicId);
    if (inner.writeFileIfAbsent) { const f = inner.writeFileIfAbsent.bind(inner); this.writeFileIfAbsent = async (p, c, o) => { chk(p); return f(p, c, noRef(o)); }; }
    if (inner.getBinaryFileSize) { const f = inner.getBinaryFileSize.bind(inner); this.getBinaryFileSize = async (p) => { chk(p); return f(p); }; }
    if (inner.readFileWithVersion) { const f = inner.readFileWithVersion.bind(inner); this.readFileWithVersion = async (p, o) => { chk(p); return f(p, noRef(o)); }; }
    if (inner.readFilesBatch) { const f = inner.readFilesBatch.bind(inner); this.readFilesBatch = async (ps, o) => { ps.forEach(chk); return f(ps, noRef(o)); }; }
    if (inner.readFileStrict) { const f = inner.readFileStrict.bind(inner); this.readFileStrict = async (p) => { chk(p); return f(p); }; }
  }

  private chk(p: string): void { assertBlobNameInTopic(p, this.kind, this.topicId); }

  async readFile(filePath: string, opts?: { ref?: string; optional?: boolean; consultOverlayOnPin?: boolean }): Promise<string | null> { this.chk(filePath); return this.inner.readFile(filePath, noRef(opts)); }
  async writeFile(filePath: string, content: string, opts?: { ref?: string; baseSha?: string }): Promise<{ version: string }> { this.chk(filePath); return this.inner.writeFile(filePath, content, noRef(opts)); }
  async listDirectory(dirPath: string, opts?: { ref?: string }): Promise<string[]> {
    this.chk(dirPath);
    return this.onlyPlainSegments(dirPath, await this.inner.listDirectory(dirPath, noRef(opts)));
  }

  private onlyPlainSegments(dirPath: string, names: string[]): string[] {
    // An entry is one plain child name (Azure and the filesystem answer with names relative to the directory), or a full blob name that is itself inside this kind and topic.
    const kept = names.filter((n) => {
      try { if (n.includes('/')) assertBlobNameInTopic(n, this.kind, this.topicId); else plainSegments(n); return true; } catch (err) { /* telemetry — silent by design: counted and WARNed once below */ return false; }
    });
    if (kept.length !== names.length) log.storage.warn({ kind: this.kind, topic: this.topicId, dropped: names.length - kept.length }, `topic backend listing of ${dirPath}: entries that are not plain path segments were dropped`);
    return kept;
  }
  async deleteFile(filePath: string, opts?: DeleteOptions): Promise<void> { this.chk(filePath); return this.inner.deleteFile(filePath, opts); }
  async fileExists(filePath: string, opts?: { ref?: string }): Promise<boolean> { this.chk(filePath); return this.inner.fileExists(filePath, noRef(opts)); }
  async readBinaryFile(filePath: string, opts?: { ref?: string }): Promise<Buffer | null> { this.chk(filePath); return this.inner.readBinaryFile(filePath, noRef(opts)); }
  async writeBinaryFile(filePath: string, content: Buffer, opts?: { ref?: string }): Promise<void> { this.chk(filePath); return this.inner.writeBinaryFile(filePath, content, noRef(opts)); }
}
