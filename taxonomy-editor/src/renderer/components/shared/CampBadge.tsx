// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2757: a camp's small badge. The camp's colour reaches the stylesheet as `--camp-color` / `--camp-tint`, so no CSS rule names a camp.
// `camp` is a camp KEY ('skeptic') or a node-id PREFIX ('skp'): the prefix and short label come from the topic, never from slicing the key.

import type { CSSProperties, ReactNode } from 'react';
import { campVarsStyle } from '../../topic/campColors';
import { useTopic } from '../../topic/TopicProvider';

export function CampBadge({ camp, className = 'pov-badge', children }: { camp: string; className?: string; children?: ReactNode }) {
  const topic = useTopic();
  const info = topic.campByKey(camp) ?? topic.campByPrefix(camp);
  const prefix = info?.prefix ?? (camp === 'situations' ? 'sit' : camp);
  return (
    // eslint-disable-next-line local/no-inline-style -- dynamic: the camp's colour tokens, one badge per camp of the topic
    <span className={className} style={campVarsStyle(prefix) as CSSProperties}>{children ?? (info?.shortLabel ?? prefix).toUpperCase()}</span>
  );
}
