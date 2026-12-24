// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2749: the provenance of one seated persona. `files` (t/2821) names the pack file behind each camp and variant.

import type { SoulProvenance } from '@lib/debate/soulDocSchema';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TopicPersonas } from './personas';

export function personaProvenance(personas: TopicPersonas['personas'], camp: string, variant?: string): SoulProvenance | undefined {
  const files = personas.files?.[camp];
  const path = variant === undefined ? files?.default : files?.variants[variant];
  const provenance = path === undefined ? undefined : personas.provenance[path];
  if (!provenance) {
    getGlobalRecorder()?.record({ type: 'system.info', component: 'topic-personas', level: 'warn', message: `Soul provenance unavailable for ${camp}: the persona answer names no file for it. soul_provenance will be absent for this seat.` });
  }
  return provenance;
}
