import { POV_KEYS, type PovKey } from '../debate/types.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';

export type PovMetaKey = PovKey | 'situations';

export interface PovMeta {
  label: string;
  shortLabel: string;
  color: string;
  cssVar: string;
  prefix: string;
}

/** What the renderer shows for the situations layer. Platform-owned (not in the manifest); only its id prefix is the topic's. */
const SITUATIONS_LOOK = { label: 'Situations', shortLabel: 'Sit', color: '#7c3aed', cssVar: '--color-sit' } as const;

/** The camp metadata of one topic context (t/1968): the context form. A converted caller passes the context it owns. */
export interface PovMetaSet {
  /** The camp keys in declared order, without situations. */
  readonly keys: readonly string[];
  /** Every camp and 'situations', in that order. */
  readonly meta: Readonly<Record<string, PovMeta>>;
  get(key: string): PovMeta | undefined;
  /** The camp a node id starts with (a prefix test), 'situations' for sit-, or undefined. */
  keyFromNodeId(nodeId: string): string | undefined;
}

export function createPovMeta(ctx: TopicContext): PovMetaSet {
  const entries: [string, PovMeta][] = ctx.camps.map((c) => [c.key, { label: c.label, shortLabel: c.shortLabel, color: c.color, cssVar: c.cssVar, prefix: c.nodePrefix }]);
  const situations: PovMeta = { ...SITUATIONS_LOOK, prefix: `${ctx.manifest.situations.prefix}-` };
  const meta: Record<string, PovMeta> = Object.freeze(Object.fromEntries([...entries, ['situations', situations]]));
  return {
    keys: ctx.campKeys,
    meta,
    get: (key) => meta[key],
    keyFromNodeId(nodeId) {
      if (nodeId.startsWith(situations.prefix)) return 'situations';
      for (const c of ctx.camps) if (nodeId.startsWith(c.nodePrefix)) return c.key;
      return undefined;
    },
  };
}

const BUILTIN = createPovMeta(BUILTIN_AI_CONTEXT);

/**
 * @deprecated [topic-wrapper] The AI topic's camp metadata. Use createPovMeta(ctx).meta with the context your app owns (t/1968).
 */
export const POV_META = BUILTIN.meta as Record<PovMetaKey, PovMeta>;

/** @deprecated [topic-wrapper] Use createPovMeta(ctx).get(key) with the context your app owns (t/1968). */
export function getPovMeta(key: PovMetaKey): PovMeta {
  return POV_META[key];
}

/** @deprecated [topic-wrapper] Use createPovMeta(ctx).keyFromNodeId(nodeId) with the context your app owns (t/1968). */
export function povKeyFromNodeId(nodeId: string): PovMetaKey | undefined {
  return BUILTIN.keyFromNodeId(nodeId) as PovMetaKey | undefined;
}

export { POV_KEYS };
export type { PovKey };
