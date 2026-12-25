// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { chatTitleFields } from './chatSummaryTitle.js';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { log } from '../logger.js';
import { getConfig } from '../runtimeConfig.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { requestTopicCamps } from './userStoreScope.js';

/**
 * Replica-independent store for anonymous (not-signed-in) users' ephemeral
 * chats, debates, and debate comments.
 *
 * Backed by a shared filesystem (an Azure Files volume mounted at /mnt/shared in
 * production — see t/683) so any container replica can serve a given session.
 * Previously this was per-process in-memory Maps, which broke when a request
 * (e.g. a debate popout window) was routed to a different replica than the one
 * that created the data.
 *
 * Layout:  <baseDir>/<sessionId>/{chats,debates,comments}/<id>.json
 *
 * - lastAccessed is stored as a timestamp in `<session>/.last-access` (content,
 *   not mtime — Azure Files mounts reject utimes/EPERM). Touched on every
 *   read/write so TTL/LRU work across replicas without shared in-memory bookkeeping.
 * - All methods are async (network filesystem — never block the event loop).
 * - Concurrent writes across replicas are last-write-wins, acceptable for
 *   low-stakes ephemeral anonymous data.
 */

interface AnonymousSessionStoreOptions {
  /** Root directory for session files. Defaults to ANON_SESSION_DIR, then
   *  /mnt/shared/anon-sessions if that mount exists, else an OS temp dir. */
  baseDir?: string;
  maxSessions?: number;
  sessionTtlMs?: number;
  maxSessionSizeBytes?: number;
  cleanupIntervalMs?: number;
}

// t/929: TTL / max-sessions / max-size now come from runtime-config
// (getConfig().sessions.*), sourced at construction (init time). The cleanup
// interval stays a constant — restart-required timer (spec §2.12).
const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

const SHARED_MOUNT = '/mnt/shared';
type Kind = 'chats' | 'debates' | 'comments' | 'glossary';

// Module-level singleton for the tmpdir fallback path. mkdtempSync creates a
// private (mode 0700) directory with an unpredictable name, eliminating the
// symlink-race attack possible with the prior predictable 'aitriad-anon-sessions'
// subdirectory (CodeQL js/insecure-temporary-file). Trade-off: sessions written
// in the previous server process are lost on restart (directory name changes).
// This is acceptable — the tmpdir path is local-dev only; production always uses
// ANON_SESSION_DIR or /mnt/shared, both of which are stable across restarts.
let _anonTmpBase: string | undefined;
function getAnonTmpBase(): string {
  if (!_anonTmpBase) _anonTmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'aitriad-anon-'));
  return _anonTmpBase;
}

function defaultBaseDir(): string {
  if (process.env.ANON_SESSION_DIR) return process.env.ANON_SESSION_DIR;
  try {
    if (fs.existsSync(SHARED_MOUNT)) return path.join(SHARED_MOUNT, 'anon-sessions');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'anonymous-session-store',
      level: 'warn',
      message: 'Failed to stat shared mount; falling back to temp dir',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    /* not mounted — fall through to temp */
  }
  return getAnonTmpBase();
}

/** Restrict a session/item id to a path-safe token (no traversal). */
function safeSegment(id: string, label: string): string {
  if (typeof id !== 'string' || id.length === 0 || id.length > 200) {
    throw Object.assign(new Error(`Invalid anonymous ${label}`), { statusCode: 400 });
  }
  if (!/^[A-Za-z0-9._-]+$/.test(id) || id === '.' || id === '..') {
    throw Object.assign(new Error(`Invalid anonymous ${label}`), { statusCode: 400 });
  }
  return id;
}

/** t/1108: the first 8 hex of sha256(session id), for log lines. The raw session id is never logged. */
export function hashSessionId(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 8);
}

/** t/3026: when the sweep first found a session whose marker holds no date. Written by the sweep only; removed by the owner's next access. */
const FIRST_SEEN = '.first-seen';

export class AnonymousSessionStore {
  private baseDir: string;
  private maxSessions: number;
  private sessionTtlMs: number;
  private maxSessionSizeBytes: number;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: AnonymousSessionStoreOptions = {}) {
    this.baseDir = opts.baseDir ?? defaultBaseDir();
    this.maxSessions = opts.maxSessions ?? getConfig().sessions.anonymousMaxSessions;
    this.sessionTtlMs = opts.sessionTtlMs ?? getConfig().sessions.anonymousTtlMs;
    this.maxSessionSizeBytes = opts.maxSessionSizeBytes ?? getConfig().sessions.anonymousMaxSizeBytes;

    const interval = opts.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    this.cleanupTimer = setInterval(() => { this.runSweep('timer'); }, interval);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
    // t/1025: one sweep at construction. Staging and prod scale to zero, so the timer's first tick
    // (5 min after start) may never come and expired sessions would sit on the share for hours.
    // Fire-and-forget: a failure is a WARN and never blocks startup.
    this.runSweep('boot');
  }

  private runSweep(trigger: 'boot' | 'timer'): void {
    this.cleanup().catch((err) => {
      log.server.warn({ err: String(err), trigger }, 'Anonymous session sweep failed; expired sessions stay until the next sweep (t/1025)');
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'anonymous-session-store',
        level: 'warn',
        message: `Anonymous session sweep failed (${trigger})`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
  }

  /** t/1025: read-time expiry. A session whose last access is older than the TTL is gone for every
   *  caller, whether or not a sweep has run: its directory is removed here (best-effort) and the
   *  caller sees an empty or missing session. A session that does not exist is not "expired". */
  private async refuseIfExpired(sessionId: string): Promise<boolean> {
    const dir = this.sessionDir(sessionId);
    const marker = path.join(dir, '.last-access');
    // Read-time expiry acts only on a complete, valid marker. touch() writes it non-atomically, so a
    // torn (empty or truncated) marker must never make a live session look expired; only the sweep
    // falls back to the directory mtime, for legacy sessions without a marker.
    const stamp = await this.readValidStamp(marker);
    if (stamp === null || Date.now() - stamp <= this.sessionTtlMs) return false;
    // Re-read once right before the delete: a concurrent touch() may have just renewed the session.
    const again = await this.readValidStamp(marker);
    if (again === null || Date.now() - again <= this.sessionTtlMs) return false;
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      log.server.info({ removed: 1, trigger: 'read' }, 'Anonymous session removed at read time (expired, t/1025)');
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'anonymous-session-store',
        level: 'warn',
        message: 'Failed to remove expired session at read time',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
    return true;
  }

  /** The marker's timestamp if it is a full epoch-ms value (13+ digits) not in the future; else null
   *  (missing, empty, truncated, unreadable, or nonsense all mean "do not treat as expired"). */
  private async readValidStamp(marker: string): Promise<number | null> {
    let content: string;
    try { content = await fsp.readFile(marker, 'utf-8'); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'anonymous-session-store',
          level: 'warn',
          message: 'Failed to read last-access marker for the read-time expiry check; treating the session as live',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      }
      return null;
    }
    const text = content.trim();
    if (!/^\d{13,}$/.test(text)) return null;
    const ts = Number(text);
    return ts > Date.now() + 60_000 ? null : ts;
  }

  // ── Path helpers ──

  private sessionDir(sessionId: string): string {
    return path.join(this.baseDir, safeSegment(sessionId, 'session id'));
  }
  private kindDir(sessionId: string, kind: Kind): string {
    return path.join(this.sessionDir(sessionId), kind);
  }
  private itemPath(sessionId: string, kind: Kind, id: string): string {
    return path.join(this.kindDir(sessionId, kind), `${safeSegment(id, 'item id')}.json`);
  }

  /** Best-effort removal of the t/3026 first-seen time. Never throws. */
  private async dropFirstSeen(dir: string): Promise<void> {
    try { await fsp.rm(path.join(dir, FIRST_SEEN), { force: true }); } catch (err) {
      log.server.warn({ errorName: (err as Error).name }, 'Anonymous session first-seen time could not be removed (t/3026)');
    }
  }

  /** Write current timestamp into a sidecar marker file (best-effort access marker).
   *  Content-based (not mtime) — the Azure Files mount rejects utimes (EPERM). */
  private async touch(sessionId: string): Promise<void> {
    const marker = path.join(this.sessionDir(sessionId), '.last-access');
    // t/3026: the owner is here, so the first-seen time no longer counts. Removed BEFORE the write, so a failed or torn marker write cannot leave an old one behind.
    await this.dropFirstSeen(this.sessionDir(sessionId));
    try {
      await fsp.writeFile(marker, String(Date.now()));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'anonymous-session-store',
        level: 'warn',
        message: 'Failed to write .last-access marker',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      /* dir may not exist yet or mount may reject — continue gracefully */
    }
  }

  /** Sum of all file sizes under a session directory. */
  private async sessionSize(sessionId: string): Promise<number> {
    let total = 0;
    for (const kind of ['chats', 'debates', 'comments', 'glossary'] as Kind[]) {
      const dir = this.kindDir(sessionId, kind);
      let files: string[];
      try { files = await fsp.readdir(dir); } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          getGlobalRecorder()?.record({
            type: 'system.error',
            component: 'anonymous-session-store',
            level: 'warn',
            message: 'Failed to read kind dir while sizing session',
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
        }
        continue;
      }
      for (const f of files) {
        try { total += (await fsp.stat(path.join(dir, f))).size; } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            getGlobalRecorder()?.record({
              type: 'system.error',
              component: 'anonymous-session-store',
              level: 'warn',
              message: 'Failed to stat file while sizing session',
              error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
            });
          }
        }
      }
    }
    return total;
  }

  private async readJson(filePath: string): Promise<unknown | null> {
    try {
      return JSON.parse(await fsp.readFile(filePath, 'utf-8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'anonymous-session-store',
          level: 'warn',
          message: 'Failed to read/parse session JSON file',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      }
      return null;
    }
  }

  /**
   * Write an item, enforcing the per-session size cap. Evicts the LRU session
   * first if this is a brand-new session that would exceed maxSessions.
   */
  private async writeItem(sessionId: string, kind: Kind, id: string, value: unknown): Promise<void> {
    const dir = this.kindDir(sessionId, kind);
    const file = this.itemPath(sessionId, kind, id);

    // t/1025: a write to an expired session starts it afresh; it must not revive the old content.
    await this.refuseIfExpired(sessionId);
    const isNewSession = !fs.existsSync(this.sessionDir(sessionId));
    if (isNewSession) await this.evictIfFull();

    await fsp.mkdir(dir, { recursive: true });

    const serialized = JSON.stringify(value);
    const newSize = Buffer.byteLength(serialized, 'utf-8');
    let oldSize = 0;
    try { oldSize = (await fsp.stat(file)).size; } catch {
      /* telemetry — silent by design: new item, file doesn't exist yet */
    }
    const projected = (await this.sessionSize(sessionId)) - oldSize + newSize;
    if (projected > this.maxSessionSizeBytes) {
      throw Object.assign(new Error('Anonymous session storage limit exceeded'), { statusCode: 429 });
    }

    await fsp.writeFile(file, serialized);
    await this.touch(sessionId);
  }

  private async evictIfFull(): Promise<void> {
    let entries: string[];
    try { entries = await fsp.readdir(this.baseDir); } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'anonymous-session-store',
        level: 'warn',
        message: 'Failed to read base dir during eviction check',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return;
    }
    if (entries.length < this.maxSessions) return;

    // Evict the least-recently-accessed session (oldest last-access timestamp).
    let oldest: string | null = null;
    let oldestTime = Infinity;
    for (const name of entries) {
      try {
        const m = await this.getLastAccess(path.join(this.baseDir, name));
        if (m < oldestTime) { oldestTime = m; oldest = name; }
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'anonymous-session-store',
          level: 'warn',
          message: 'Failed to read last-access during LRU eviction',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        /* skip */
      }
    }
    if (oldest) {
      try {
        await fsp.rm(path.join(this.baseDir, oldest), { recursive: true, force: true });
        log.server.info(`Anonymous session evicted (LRU): ${oldest.slice(0, 8)}...`);
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'anonymous-session-store',
          level: 'warn',
          message: 'Failed to evict LRU session; proceeding with new session',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      }
    }
  }

  private async listKind(sessionId: string, kind: Kind): Promise<Record<string, unknown>[]> {
    if (await this.refuseIfExpired(sessionId)) return [];
    const dir = this.kindDir(sessionId, kind);
    let files: string[];
    try { files = await fsp.readdir(dir); } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'anonymous-session-store',
        level: 'warn',
        message: 'Failed to read kind dir; returning empty list',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return [];
    }
    const items: Record<string, unknown>[] = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const data = await this.readJson(path.join(dir, f));
      if (data && typeof data === 'object') items.push(data as Record<string, unknown>);
    }
    await this.touch(sessionId);
    return items;
  }

  // ── Chat CRUD ──

  async listChats(sessionId: string): Promise<unknown[]> {
    const chats = await this.listKind(sessionId, 'chats');
    return chats.map(c => ({
      id: c.id,
      title: c.title || 'Untitled',
      created_at: c.created_at || '',
      updated_at: c.updated_at || c.created_at || '',
      mode: c.mode || '',
      pover: c.pover || '',
      ...chatTitleFields(c),
    })).sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }

  async loadChat(sessionId: string, chatId: string): Promise<unknown | null> {
    if (await this.refuseIfExpired(sessionId)) return null;
    const data = await this.readJson(this.itemPath(sessionId, 'chats', chatId));
    if (data !== null) await this.touch(sessionId);
    return data;
  }

  async saveChat(sessionId: string, chat: unknown): Promise<void> {
    const c = chat as { id: string };
    await this.writeItem(sessionId, 'chats', c.id, chat);
  }

  async deleteChat(sessionId: string, chatId: string): Promise<void> {
    await fsp.rm(this.itemPath(sessionId, 'chats', chatId), { force: true });
    await this.touch(sessionId);
  }

  // ── Debate CRUD ──

  /**
   * t/4680 parity note: debateStore.ts's `inquiry-debate-*` filename convention
   * (quota-exempt AND listed, as of t/4680) has no analog here on purpose. This
   * store already lists every file under `<session>/debates/` with no filename
   * split (one flat namespace, no prefix-based quota check anywhere in this
   * class), and `saveDebateSession`'s anonymous branch in debateStore.ts never
   * reads `opts.excludeFromQuota`/`opts.listedButExempt` at all. So an anonymous
   * "Ask a Question" debate is already quota-exempt (no quota check exists for
   * anon) and already listed (every saved debate is) — the t/4678/t/4680
   * "listed, quota-exempt" invariant holds here with zero code change.
   */
  async listDebates(sessionId: string): Promise<unknown[]> {
    const debates = await this.listKind(sessionId, 'debates');
    const campsOf = await requestTopicCamps();
    return debates.map(d => {
      // t/2725: project model + turn_count so the debate table's Turns/Model columns populate
      // for anon hosted-web users. Mirrors debateStore.listDebateSessions / main/debateIO.ts —
      // this producer previously dropped both, leaving both columns empty ("—") on web.
      const transcript = Array.isArray(d.transcript) ? (d.transcript as { type?: string }[]) : [];
      return {
        id: d.id,
        title: d.title || d.topic || 'Untitled Debate',
        created_at: d.created_at || '',
        updated_at: d.updated_at || d.created_at || '',
        phase: d.phase || 'unknown',
        model: d.debate_model,
        turn_count: transcript.filter(t => t.type === 'statement' || t.type === 'opening').length,
        camps: campsOf(d.transcript), // t/1312, t/3363
      };
    }).sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }

  async listDebatesMeta(sessionId: string): Promise<unknown[]> {
    return this.listDebates(sessionId);
  }

  async loadDebate(sessionId: string, debateId: string): Promise<unknown | null> {
    const expired = await this.refuseIfExpired(sessionId);
    const data = expired ? null : await this.readJson(this.itemPath(sessionId, 'debates', debateId));
    if (data !== null) await this.touch(sessionId);
    else await this.traceDebateMiss(sessionId, debateId, expired);
    return data;
  }

  /** t/1108: on a debate-load miss, say what the directory looked like so 'never written' can be told
   *  from 'written then gone'. Names and counts only, never content; the session id is hashed. Best-effort:
   *  it must never turn a miss into a different failure. */
  private async traceDebateMiss(sessionId: string, debateId: string, expired: boolean): Promise<void> {
    const sessionHash = hashSessionId(sessionId);
    try {
      const exists = async (p: string): Promise<boolean> => fsp.stat(p).then(() => true, () => false);
      const sessionDirExists = await exists(this.sessionDir(sessionId));
      const debatesDir = this.kindDir(sessionId, 'debates');
      const debatesDirExists = await exists(debatesDir);
      const debatesFileCount = debatesDirExists ? (await fsp.readdir(debatesDir).catch(() => [] as string[])).length : 0;
      const lastAccessMarkerPresent = await exists(path.join(this.sessionDir(sessionId), '.last-access'));
      log.server.warn(
        { sessionHash, debateId, sessionDirExists, debatesDirExists, debatesFileCount, lastAccessMarkerPresent, expiredAtRead: expired },
        'Anonymous debate load miss (t/1108)',
      );
    } catch (err) {
      log.server.warn({ sessionHash, debateId, err: String(err) }, 'Anonymous debate load miss; the directory check itself failed (t/1108)');
    }
  }

  /** t/1108: after a save, what the file looks like on disk (relative path, size, whether it exists). */
  async debateFileState(sessionId: string, debateId: string): Promise<{ relPath: string; exists: boolean; bytes: number }> {
    const relPath = `${hashSessionId(sessionId)}/debates/${debateId}.json`;
    try {
      const st = await fsp.stat(this.itemPath(sessionId, 'debates', debateId));
      return { relPath, exists: true, bytes: st.size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.server.warn({ relPath, err: String(err) }, 'Anonymous debate file stat after save failed (t/1108)');
      }
      return { relPath, exists: false, bytes: 0 };
    }
  }

  async saveDebate(sessionId: string, debate: unknown): Promise<void> {
    const d = debate as { id: string };
    await this.writeItem(sessionId, 'debates', d.id, debate);
  }

  async deleteDebate(sessionId: string, debateId: string): Promise<void> {
    await fsp.rm(this.itemPath(sessionId, 'debates', debateId), { force: true });
    // Also clean up comments and the glossary (t/1528)
    await fsp.rm(this.itemPath(sessionId, 'comments', debateId), { force: true });
    await fsp.rm(this.itemPath(sessionId, 'glossary', debateId), { force: true });
    await this.touch(sessionId);
  }

  // ── Debate comments ──

  async loadDebateComments(sessionId: string, debateId: string): Promise<unknown | null> {
    if (await this.refuseIfExpired(sessionId)) return null;
    const data = await this.readJson(this.itemPath(sessionId, 'comments', debateId));
    if (data !== null) await this.touch(sessionId);
    return data;
  }

  async saveDebateComments(sessionId: string, debateId: string, data: unknown): Promise<void> {
    await this.writeItem(sessionId, 'comments', debateId, data);
  }

  // ── Debate glossary (t/1528): the admin layer file, one per debate, same shape as comments ──

  async loadDebateGlossary(sessionId: string, debateId: string): Promise<unknown | null> {
    if (await this.refuseIfExpired(sessionId)) return null;
    const data = await this.readJson(this.itemPath(sessionId, 'glossary', debateId));
    if (data !== null) await this.touch(sessionId);
    return data;
  }

  async saveDebateGlossary(sessionId: string, debateId: string, data: unknown): Promise<void> {
    await this.writeItem(sessionId, 'glossary', debateId, data);
  }

  // ── Lifecycle ──

  /** Read the last-access timestamp from the sidecar marker (content-based),
   *  falling back to dir mtime for legacy sessions without the marker. */
  private async getLastAccess(sessionDir: string): Promise<number> {
    const marker = path.join(sessionDir, '.last-access');
    try {
      const content = await fsp.readFile(marker, 'utf-8');
      const ts = parseInt(content, 10);
      if (!Number.isNaN(ts)) return ts;
    } catch {
      /* telemetry — silent by design: marker may not exist (legacy session) */
    }
    return (await fsp.stat(sessionDir)).mtimeMs;
  }

  /** t/3026: how many sessions the last sweep could not date at all, so the WARN is written when that changes and not on every sweep. */
  private lastKeptUnknownAge = 0;

  /** t/3008: may the expiry sweep delete this session? Read again right before the delete. A legacy session with NO marker is dated by its directory. A marker that
   *  cannot be read keeps the session. t/3026 (TL t/3026#2): a marker that is there but holds no date is not kept forever: the sweep records when it first found it,
   *  in its own file, and that time is the session's age until the owner's next access gives it a real one. */
  private async sweepVerdict(dir: string): Promise<'expired' | 'live' | 'newly-dated' | 'unreadable'> {
    const marker = path.join(dir, '.last-access');
    const age = (stamp: number): 'expired' | 'live' => (Date.now() - stamp > this.sessionTtlMs ? 'expired' : 'live');
    const stamp = await this.readValidStamp(marker);
    if (stamp !== null) {
      await this.dropFirstSeen(dir); // t/3026: a dated session must not keep an old first-seen time for a later torn marker to fall back on
      return age(stamp);
    }
    try { await fsp.readFile(marker, 'utf-8'); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') { log.server.warn({ errorName: (err as Error).name }, 'Anonymous session kept: its age could not be read (t/3008)'); return 'unreadable'; }
      return age((await fsp.stat(dir)).mtimeMs);
    }
    const firstSeen = await this.readValidStamp(path.join(dir, FIRST_SEEN));
    if (firstSeen !== null) return age(firstSeen);
    await fsp.writeFile(path.join(dir, FIRST_SEEN), String(Date.now()));
    return 'newly-dated';
  }

  /** Delete sessions whose last access is older than the TTL. */
  async cleanup(): Promise<void> {
    let entries: string[];
    try { entries = await fsp.readdir(this.baseDir); } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'anonymous-session-store',
        level: 'warn',
        message: 'Failed to read base dir during cleanup sweep',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return;
    }
    let evicted = 0;
    let keptUnknownAge = 0;
    let newlyDated = 0;
    for (const name of entries) {
      const dir = path.join(this.baseDir, name);
      try {
        const verdict = await this.sweepVerdict(dir);
        if (verdict === 'unreadable') keptUnknownAge++;
        if (verdict === 'newly-dated') newlyDated++;
        if (verdict === 'expired') {
          await fsp.rm(dir, { recursive: true, force: true });
          evicted++;
        }
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'anonymous-session-store',
          level: 'warn',
          message: 'Failed to stat/remove session dir during cleanup',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        /* skip */
      }
    }
    if (newlyDated > 0) log.server.warn({ newlyDated }, 'Anonymous session cleanup found sessions with no usable date; they expire after the retention period from now (t/3026)');
    if (keptUnknownAge > 0 && keptUnknownAge !== this.lastKeptUnknownAge) {
      log.server.warn({ keptUnknownAge }, 'Anonymous session cleanup kept sessions whose marker cannot be read: they never expire until it is repaired or they are removed (t/3026)');
    }
    this.lastKeptUnknownAge = keptUnknownAge;
    if (evicted > 0) {
      log.server.info(`Anonymous session cleanup: evicted ${evicted} expired sessions`);
    }
  }

  async destroy(sessionId: string): Promise<void> {
    await fsp.rm(this.sessionDir(sessionId), { recursive: true, force: true });
  }

  stop(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  async activeSessionCount(): Promise<number> {
    try { return (await fsp.readdir(this.baseDir)).length; } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'anonymous-session-store',
        level: 'warn',
        message: 'Failed to read base dir for active session count',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return 0;
    }
  }
}

let globalStore: AnonymousSessionStore | null = null;

export function initAnonymousSessionStore(opts?: AnonymousSessionStoreOptions): AnonymousSessionStore {
  if (globalStore) globalStore.stop();
  globalStore = new AnonymousSessionStore(opts);
  return globalStore;
}

export function getAnonymousSessionStore(): AnonymousSessionStore | null {
  return globalStore;
}
