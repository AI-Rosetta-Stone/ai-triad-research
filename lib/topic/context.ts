// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * TopicContext: the one door through which platform code reads a topic (design t/1943#2 section 4, v3 #8).
 *
 * PURE. `createTopicContext` does no I/O, reads no environment variable and keeps no module-level state: the lookup tables are
 * built inside the call and live on the returned object, so two contexts never share state (ADR-0004 s4 rules 1 and 6). The
 * caller supplies `packRoot` (a directory, or a virtual root when the pack is read through a storage backend) and, per call,
 * the ACTIVE taxonomy directory (apps switch it at run time; the context holds no "active directory" state).
 */

import { ActionableError } from '../debate/errors.js';
import type { IntroFields } from './intro.js';
import type { WordingSlotId, WordingSlots } from './wording.js';
import { CAMP_SLOTS, PACK_DIR, PACK_PATH, hasReservedDeviceName, type Camp, type CampVariant, type TopicId, type CampSlot, type CompatRecordId, type TopicManifest } from './schema.js';

/** The fixed BDI categories (ADR-0005 s2): the platform's theory, not the topic's. */
export const BDI_CATEGORIES = ['desires', 'beliefs', 'intentions'] as const;

export interface CampInfo extends Camp {
  /** The label shown in tight places: the manifest's `shortLabel`, else the prefix capitalised ('Acc'). */
  shortLabel: string;
  /** '--color-' + prefix. */
  cssVar: string;
  /** prefix + '-'. */
  nodePrefix: string;
  /** taxonomyFile without its extensions: the third camp vocabulary (key, prefix, file stem). */
  fileStem: string;
  /** The palette slot the screens draw the camp in: the one the manifest declares, else the one of its position (see `campSlotsDeclared`). */
  slot: CampSlot;
}

export interface PersonaFile {
  campKey: string;
  /** null for the camp's default persona. */
  variantId: string | null;
  /** The pack-relative path. */
  packPath: string;
  /** packRoot joined with packPath. */
  path: string;
}

export interface TopicContext {
  readonly id: TopicId;
  /**
   * True for a context built from a whole manifest (it has a pack layout); false for a page's context (createPageTopicContext), where every
   * path member (`manifest`, `packRoot`, `taxonomyDir`, `resolve`, the file members, a camp's `fileStem`/`taxonomyFile`/`persona`) throws
   * `page_context_no_pack_layout`. Ask first; no `try` needed (t/2673#4 amendment 3).
   */
  readonly hasPackLayout: boolean;
  /** The situations layer's id prefix ('sit'), readable from both kinds of context. */
  readonly situationsPrefix: string;
  /** The topic's display name, readable from both kinds of context (t/2673 criterion 4). */
  readonly name: string;
  readonly issue: string;
  /** `topic.framing.domainPhrase`. */
  readonly domainPhrase: string;
  readonly subtopics: readonly string[];
  /** True when the manifest declares a palette slot for its camps; false means each camp's `slot` came from its position, and a screen logs one WARN per topic (Design t/2745). */
  readonly campSlotsDeclared: boolean;
  /** The names a pack stores per camp for a record (ADR-0005 section 7): camp key to stored name, or undefined when the pack has no entry for the record. */
  compatNames(recordId: CompatRecordId): Readonly<Record<string, string>> | undefined;
  /** The switcher line: the manifest's `topic.summary`, else its `issue`. Readable from both kinds. */
  readonly summary: string;
  /** The pack's wording slots that read and passed their checks; a slot not here is absent (t/2741). Prompt material: a page context has none unless a tool route supplies them. */
  readonly wordingSlots: Readonly<Partial<WordingSlots>>;
  /** One wording slot, or undefined when the pack lacks it. The consumer applies the slot's `ifAbsent` (omit the block, or derive a neutral value from the manifest). */
  wording<K extends WordingSlotId>(id: K): WordingSlots[K] | undefined;
  /** The pack's intro copy fields that read and passed their checks. Shown on pages, so the public topic form carries it. */
  readonly intro: Readonly<Partial<IntroFields>>;
  readonly manifest: Readonly<TopicManifest>;
  readonly packRoot: string;
  /** Declared order = debate seat order. */
  readonly camps: readonly CampInfo[];
  readonly campKeys: readonly string[];
  /** ^(acc|saf|skp)-(desires|beliefs|intentions)-[0-9]{3}$ built from the declared prefixes. */
  readonly nodeIdPattern: RegExp;
  readonly modules: { readonly policyActions: boolean; readonly empiricalFactCheck: boolean };
  /** The pack's default taxonomy directory (pack-relative). */
  readonly taxonomyDir: string;
  campByKey(key: string): CampInfo | undefined;
  campByPrefix(prefix: string): CampInfo | undefined;
  /** The camp a node id belongs to, 'situations' for sit-NNN, or undefined. */
  campOfNodeId(nodeId: string): CampInfo | 'situations' | undefined;
  /** A camp node id or a situation id. */
  isNodeId(id: string): boolean;
  /** The camp keys joined for an error message ('accelerationist|safetyist|skeptic'). */
  campKeyList(separator?: string): string;
  /** packRoot + '/' + a checked pack path. */
  resolve(packPath: string): string;
  /** The taxonomy file of a camp in `dir` (default: the pack's taxonomy directory). */
  taxonomyFile(campKey: string, dir?: string): string;
  situationsFile(dir?: string): string;
  situationsFallbackFile(dir?: string): string | undefined;
  policyActionsFile(dir?: string): string | undefined;
  /** Every persona file, camp by camp in declared order: the default first, then its variants. */
  personaFiles(): PersonaFile[];
}

const CODE = 'pack_path_invalid';

function pathError(problem: string, value: string): ActionableError {
  return new ActionableError({
    goal: 'Resolve a path inside a topic pack',
    problem: `${problem} (got "${value.slice(0, 80)}")`,
    location: 'lib/topic/context.ts',
    nextSteps: ['Use a relative path made of letters, digits, "_" and "-", separated by "/", with at most three short extensions on the last segment.'],
    code: CODE,
  });
}

/** The lexical containment check shared by every reader and by `resolve`: refuses absolute paths, backslashes, '.', '..', empty segments, drive letters and anything outside the fixed segment pattern. */
export function assertPackPath(packPath: string): string {
  if (typeof packPath !== 'string' || !PACK_PATH.test(packPath)) throw pathError('not a relative file path inside the pack', String(packPath));
  if (hasReservedDeviceName(packPath)) throw pathError('a path segment is a Windows device name', packPath);
  return packPath;
}

/** The same check for a directory. */
export function assertPackDir(dir: string): string {
  if (typeof dir !== 'string' || !PACK_DIR.test(dir)) throw pathError('not a relative directory inside the pack', String(dir));
  if (hasReservedDeviceName(dir)) throw pathError('a path segment is a Windows device name', dir);
  return dir;
}

export const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

function campInfoOf(c: Camp, index: number): CampInfo {
  const stem = c.taxonomyFile.split('.')[0];
  return { ...c, shortLabel: c.shortLabel ?? capitalise(c.prefix), cssVar: `--color-${c.prefix}`, nodePrefix: `${c.prefix}-`, fileStem: stem, slot: c.slot ?? CAMP_SLOTS[Math.min(index, CAMP_SLOTS.length - 1)] };
}

/** Build a context from a parsed manifest. Pure: no I/O, no environment, no module state. */
/** What the loader read from the pack's wording and intro files, already through the tolerant readers (wording.ts, intro.ts). Absent: every slot and field is absent. */
export interface TopicContent { wording?: Readonly<Partial<WordingSlots>>; intro?: Readonly<Partial<IntroFields>> }

export function createTopicContext(manifest: TopicManifest, opts: { packRoot: string } & TopicContent): TopicContext {
  const frozen = deepFreeze(structuredClone(manifest));
  const root = opts.packRoot.replace(/[\\/]+$/, '');
  const camps = Object.freeze(frozen.camps.map((c, i) => Object.freeze(campInfoOf(c, i))));
  const byKey = new Map(camps.map((c) => [c.key, c]));
  const byPrefix = new Map(camps.map((c) => [c.prefix, c]));
  const alternation = camps.map((c) => c.prefix).join('|');
  const nodeIdPattern = new RegExp(`^(${alternation})-(${BDI_CATEGORIES.join('|')})-[0-9]{3}$`);
  const situationId = new RegExp(`^${frozen.situations.prefix}-[0-9]{3}$`);
  const nodeParts = new RegExp(`^([a-z]+)-(${BDI_CATEGORIES.join('|')})-[0-9]{3}$`);
  const resolve = (p: string): string => `${root}/${assertPackPath(p)}`;
  const inDir = (file: string, dir: string | undefined): string => resolve(`${assertPackDir(dir ?? frozen.topic.taxonomyDir)}/${file}`);
  const policy = frozen.modules.policyActions;

  const ctx: TopicContext = {
    id: frozen.topic.id,
    hasPackLayout: true,
    situationsPrefix: frozen.situations.prefix,
    name: frozen.topic.name,
    issue: frozen.topic.issue,
    domainPhrase: frozen.topic.framing.domainPhrase,
    subtopics: frozen.topic.subtopics,
    campSlotsDeclared: frozen.camps.every((c) => c.slot !== undefined),
    compatNames: (id) => frozen.compat?.campFields?.[id],
    summary: frozen.topic.summary ?? frozen.topic.issue,
    wordingSlots: deepFreeze(structuredClone(opts.wording ?? {})),
    wording: (id) => (opts.wording ? structuredClone(opts.wording[id]) : undefined),
    intro: deepFreeze(structuredClone(opts.intro ?? {})),
    manifest: frozen,
    packRoot: root,
    camps,
    campKeys: Object.freeze(camps.map((c) => c.key)),
    nodeIdPattern,
    modules: Object.freeze({ policyActions: policy.enabled, empiricalFactCheck: frozen.modules.empiricalFactCheck.enabled }),
    taxonomyDir: frozen.topic.taxonomyDir,
    campByKey: (key) => byKey.get(key),
    campByPrefix: (prefix) => byPrefix.get(prefix),
    campOfNodeId(nodeId) {
      if (situationId.test(nodeId)) return 'situations';
      const m = nodeParts.exec(nodeId);
      return m ? byPrefix.get(m[1]) : undefined;
    },
    isNodeId: (id) => nodeIdPattern.test(id) || situationId.test(id),
    campKeyList: (separator = '|') => camps.map((c) => c.key).join(separator),
    resolve,
    taxonomyFile(campKey, dir) {
      const c = byKey.get(campKey);
      if (!c) throw new ActionableError({ goal: 'Find the taxonomy file of a camp', problem: `"${campKey.slice(0, 40)}" is not a camp of topic ${frozen.topic.id} (camps: ${camps.map((x) => x.key).join(', ')})`, location: 'lib/topic/context.ts', nextSteps: ['Use one of the topic\'s camp keys.'], code: 'camp_unknown' });
      return inDir(c.taxonomyFile, dir);
    },
    situationsFile: (dir) => inDir(frozen.situations.file, dir),
    situationsFallbackFile: (dir) => (frozen.situations.fallbackFile === undefined ? undefined : inDir(frozen.situations.fallbackFile, dir)),
    policyActionsFile: (dir) => (policy.enabled ? inDir(policy.file, dir) : undefined),
    personaFiles() {
      const out: PersonaFile[] = [];
      for (const c of camps) {
        out.push({ campKey: c.key, variantId: null, packPath: c.persona, path: resolve(c.persona) });
        for (const v of c.variants as readonly CampVariant[]) out.push({ campKey: c.key, variantId: v.id, packPath: v.persona, path: resolve(v.persona) });
      }
      return out;
    },
  };
  return Object.freeze(ctx);
}
