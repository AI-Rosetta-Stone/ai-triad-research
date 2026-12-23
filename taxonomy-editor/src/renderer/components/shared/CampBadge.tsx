// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2757: a camp's small badge. The camp's colour reaches the stylesheet as `--camp-color` / `--camp-tint` (set here, from the node id's prefix),
// so no CSS rule names a camp and a topic with other camps is coloured the same way.

import type { CSSProperties, ReactNode } from 'react';
import { campVarsStyle } from '../../topic/campColors';

export function CampBadge({ prefix, className = 'pov-badge', children }: { prefix: string; className?: string; children: ReactNode }) {
  return (
    // eslint-disable-next-line local/no-inline-style -- dynamic: the camp's colour tokens, one badge per camp of the topic
    <span className={className} style={campVarsStyle(prefix) as CSSProperties}>{children}</span>
  );
}
