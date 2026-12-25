import path from 'path';
import { listPackDirSync, readPackFileSync } from '../topic/packFiles.js';
import type {
  StandardizedTerm,
  ColloquialTerm,
  DictionaryVersion,
  StandardizedTermFilter,
  ColloquialTermFilter,
} from './types.js';

const EXPECTED_SCHEMA_VERSION = '1.0.0';

export class DictionaryLoader {
  private readonly dictionaryDir: string;
  private version: DictionaryVersion | null = null;
  private standardizedCache: Map<string, StandardizedTerm> | null = null;
  private colloquialCache: Map<string, ColloquialTerm> | null = null;

  constructor(dictionaryDir: string) {
    this.dictionaryDir = dictionaryDir;
  }

  getDictionaryDir(): string {
    return this.dictionaryDir;
  }

  // A topic's dictionary may come from someone else, so every read goes through the safe path (t/3281). The parent folder is
  // the root, so a dictionary folder that is itself a link out of it is refused too.
  private packPath(relative: string): [root: string, packPath: string] {
    const dir = path.resolve(this.dictionaryDir);
    return [path.dirname(dir), `${path.basename(dir)}/${relative}`];
  }

  /** The file's text, or null when it does not exist. */
  private readText(relative: string): string | null {
    return readPackFileSync(...this.packPath(relative))?.toString('utf-8') ?? null;
  }

  /** The .json files of one term folder; none when the folder does not exist. */
  private termFiles(folder: string): { file: string; text: string }[] {
    const names = listPackDirSync(...this.packPath(folder)) ?? [];
    return names.filter((n) => n.endsWith('.json')).flatMap((file) => {
      const text = this.readText(`${folder}/${file}`);
      return text === null ? [] : [{ file, text }];
    });
  }

  getVersion(): DictionaryVersion {
    if (!this.version) {
      const versionPath = path.join(this.dictionaryDir, 'schema', 'version.json');
      const text = this.readText('schema/version.json');
      if (text === null) {
        throw new Error(
          `Dictionary version file not found at ${versionPath}. ` +
          `Is the dictionary directory initialized?`
        );
      }
      this.version = JSON.parse(text) as DictionaryVersion;
      if (this.version.schema_version !== EXPECTED_SCHEMA_VERSION) {
        throw new Error(
          `Dictionary schema version mismatch: expected ${EXPECTED_SCHEMA_VERSION}, ` +
          `got ${this.version.schema_version}. Run the migration script or update the loader.`
        );
      }
    }
    return this.version;
  }

  private loadAllStandardized(): Map<string, StandardizedTerm> {
    if (this.standardizedCache) return this.standardizedCache;
    this.getVersion();
    const map = new Map<string, StandardizedTerm>();
    for (const { file, text } of this.termFiles('standardized')) {
      const raw = JSON.parse(text) as StandardizedTerm;
      if (raw.$schema_version !== EXPECTED_SCHEMA_VERSION) {
        throw new Error(
          `Schema version mismatch in ${file}: expected ${EXPECTED_SCHEMA_VERSION}, ` +
          `got ${raw.$schema_version}`
        );
      }
      map.set(raw.canonical_form, raw);
    }
    this.standardizedCache = map;
    return map;
  }

  private loadAllColloquial(): Map<string, ColloquialTerm> {
    if (this.colloquialCache) return this.colloquialCache;
    this.getVersion();
    const map = new Map<string, ColloquialTerm>();
    for (const { file, text } of this.termFiles('colloquial')) {
      const raw = JSON.parse(text) as ColloquialTerm;
      if (raw.$schema_version !== EXPECTED_SCHEMA_VERSION) {
        throw new Error(
          `Schema version mismatch in ${file}: expected ${EXPECTED_SCHEMA_VERSION}, ` +
          `got ${raw.$schema_version}`
        );
      }
      map.set(raw.colloquial_term, raw);
    }
    this.colloquialCache = map;
    return map;
  }

  getStandardized(canonical_form: string): StandardizedTerm | null {
    return this.loadAllStandardized().get(canonical_form) ?? null;
  }

  getColloquial(term: string): ColloquialTerm | null {
    return this.loadAllColloquial().get(term) ?? null;
  }

  listStandardized(filters?: StandardizedTermFilter): StandardizedTerm[] {
    const all = Array.from(this.loadAllStandardized().values());
    if (!filters) return all;
    return all.filter((t) => {
      if (filters.primary_camp_origin && t.primary_camp_origin !== filters.primary_camp_origin) return false;
      if (filters.coinage_status && t.coinage_status !== filters.coinage_status) return false;
      if (filters.contains_term) {
        const needle = filters.contains_term.toLowerCase();
        const haystack = `${t.canonical_form} ${t.display_form} ${t.definition}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }

  listColloquial(filters?: ColloquialTermFilter): ColloquialTerm[] {
    const all = Array.from(this.loadAllColloquial().values());
    if (!filters) return all;
    return all.filter((t) => {
      if (filters.status && t.status !== filters.status) return false;
      if (filters.standardized_target) {
        const target = filters.standardized_target;
        if (!t.resolves_to.some((r) => r.standardized_term === target)) return false;
      }
      return true;
    });
  }

  getCanonicalFormSet(): Set<string> {
    return new Set(this.loadAllStandardized().keys());
  }

  getDisplayFormMap(): Map<string, string> {
    const map = new Map<string, string>();
    for (const [canonical, term] of this.loadAllStandardized()) {
      map.set(canonical, term.display_form);
    }
    return map;
  }

  invalidateCache(): void {
    this.version = null;
    this.standardizedCache = null;
    this.colloquialCache = null;
  }
}

export function createLoader(dictionaryDir: string): DictionaryLoader {
  return new DictionaryLoader(dictionaryDir);
}
