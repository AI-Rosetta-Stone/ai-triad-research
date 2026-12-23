// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2b-1: the camp choices of a <select>, and a camp's colour, both read from the topic's own camps (in its order) instead of three named literals.

import type { TopicContext } from '@lib/topic/browser';
import { useTopic } from '../../topic/TopicProvider';

/** One <option> per camp of the topic, in the topic's order, value = the camp key, text = its label. */
export function CampOptions({ withSituations = false }: { withSituations?: boolean }) {
  const topic = useTopic();
  return (
    <>
      {topic.camps.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
      {withSituations && <option value="situations">Situations</option>}
    </>
  );
}

/** A function from a node id to the key of the camp of the topic it belongs to ('acc-beliefs-001' to 'accelerationist' for the AI topic), or undefined (situations, an unknown prefix). */
export function useCampKeyOfNodeId(): (nodeId: string) => string | undefined {
  const topic = useTopic();
  return (nodeId: string) => { const c = topic.campOfNodeId(nodeId); return c && c !== 'situations' ? c.key : undefined; };
}

/** The CSS colour variable of a camp key (its manifest `cssVar`, the colour token named for its prefix), `situations` included; undefined for a key that is neither. */
export function campColorVar(topic: TopicContext, key: string): string | undefined {
  if (key === 'situations') return 'var(--color-sit)';
  const camp = topic.campByKey(key);
  return camp ? `var(${camp.cssVar})` : undefined;
}

/** t/2757: a camp's colour by its key or node-id prefix, `situations` / `sit` included, from the topic's camps. Undefined for anything else (a caller keeps its own neutral). */
export function useCampColor(): (keyOrPrefix: string) => string | undefined {
  const topic = useTopic();
  return (keyOrPrefix: string) => {
    if (keyOrPrefix === 'sit') return campColorVar(topic, 'situations');
    return campColorVar(topic, keyOrPrefix) ?? campColorVar(topic, topic.campByPrefix(keyOrPrefix)?.key ?? '');
  };
}

/** t/3032: a camp's three-letter mark by its key or node-id prefix, lower case, from the topic (skeptic reads 'skp', never a slice of the key). Anything else keeps its first three letters. */
export function useCampShort(): (keyOrPrefix: string) => string {
  const topic = useTopic();
  return (keyOrPrefix: string) => {
    const camp = topic.campByKey(keyOrPrefix) ?? topic.campByPrefix(keyOrPrefix);
    return (camp ? camp.shortLabel ?? camp.prefix : keyOrPrefix.slice(0, 3)).toLowerCase();
  };
}
