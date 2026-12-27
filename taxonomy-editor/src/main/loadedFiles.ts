// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3558: what each window's copy of the data looked like on disk when it read it for editing. The app saves whole files from memory,
 * so a save over a file that a script, a data update or another window has changed since would silently undo that change. A save asks
 * here first and is refused; reading the file for editing again (the reload) clears it.
 *
 * Only reads that fill the editor's memory are noted. Other reads of the same file must not move the note, or they would hide a change
 * the memory does not have. Electron-free: `owner` is the window's webContents id.
 */

import { createHash } from 'crypto';
import path from 'path';

type Owner = number;

export interface LoadedFilesDeps {
  /** The file's bytes; throws with code ENOENT when it is not there. */
  read(file: string): Buffer;
}

/** A save refused because of these files (names only). The bridge turns it into the message the person sees. */
export interface StaleSave {
  staleFiles: string[];
}

const digest = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

export function createLoadedFiles(deps: LoadedFilesDeps) {
  const files = new Map<Owner, Map<string, string>>();
  const records = new Map<Owner, Map<string, string>>();
  const offered = new Map<Owner, Map<string, string>>(); // re-read, but the page has not said it uses that copy

  const fileDigest = (file: string): string => {
    try {
      return digest(deps.read(file));
    } catch (err) {
      /* telemetry — silent by design: ENOENT is expected (a deleted file is a change); anything else is rethrown to the save */
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
      throw err; // an unreadable file must not pass as unchanged
    }
  };
  const of = <V>(map: Map<Owner, Map<string, V>>, owner: Owner): Map<string, V> => {
    let own = map.get(owner);
    if (!own) map.set(owner, (own = new Map<string, V>()));
    return own;
  };

  return {
    /** The state of these files now. Take it BEFORE reading them: a write in between then shows as a change, not as loaded. */
    snapshot(paths: readonly string[]): [string, string][] {
      return paths.map((file) => [path.resolve(file), fileDigest(file)]);
    },
    /** This window's memory now holds what the snapshot saw. Call only after the read succeeded. */
    loaded(owner: Owner, snapshot: readonly [string, string][]): void {
      for (const [file, seen] of snapshot) of(files, owner).set(file, seen);
    },
    /**
     * A read for the editor that the page may still throw away (one file of a reload fails). Until `inUse`, a save is compared with
     * the copy the page had before. A file this window never loaded has no earlier copy, so it counts at once.
     */
    offered(owner: Owner, snapshot: readonly [string, string][]): void {
      const own = of(files, owner);
      for (const [file, seen] of snapshot) {
        if (own.has(file)) of(offered, owner).set(file, seen);
        else own.set(file, seen);
      }
    },
    /** The page now shows and saves the copy it was last offered. */
    inUse(owner: Owner, paths: readonly string[]): void {
      for (const file of paths.map((p) => path.resolve(p))) {
        const seen = offered.get(owner)?.get(file);
        if (seen === undefined) continue;
        of(files, owner).set(file, seen);
        offered.get(owner)?.delete(file);
      }
    },
    /** The app's own write of a whole file from this window's memory: disk and memory agree again. */
    saved(owner: Owner, file: () => string): void {
      const own = files.get(owner);
      if (!own) return; // this window loaded nothing for editing
      const key = path.resolve(file());
      if (own.has(key)) own.set(key, fileDigest(key));
    },
    /** Names of the files in `dir` this window loaded that are different on disk now. */
    changed(owner: Owner, dir: () => string, only: (name: string, wasAbsent: boolean) => boolean = () => true): string[] {
      const own = files.get(owner);
      if (!own) return [];
      const within = path.resolve(dir());
      return [...own]
        .filter(([file, seen]) => path.dirname(file) === within && only(path.basename(file), seen === 'absent') && fileDigest(file) !== seen)
        .map(([file]) => path.basename(file));
    },
    /** Records of one shared file that are saved one at a time (the conflicts). */
    loadedRecords(owner: Owner, entries: readonly (readonly [string, unknown])[]): void {
      records.set(owner, new Map(entries.map(([id, value]) => [id, digest(JSON.stringify(value) ?? '')])));
    },
    savedRecord(owner: Owner, id: string, current: unknown): void {
      const own = records.get(owner);
      if (own?.has(id)) own.set(id, digest(JSON.stringify(current) ?? ''));
    },
    recordChanged(owner: Owner, id: string, current: unknown): boolean {
      const seen = records.get(owner)?.get(id);
      return seen !== undefined && seen !== digest(JSON.stringify(current) ?? '');
    },
  };
}
