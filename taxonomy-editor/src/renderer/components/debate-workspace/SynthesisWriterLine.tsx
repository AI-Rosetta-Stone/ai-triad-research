// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745: which model wrote a synthesis, shown only when it was recorded, that is when it was not the debate's own model.

import { synthesisModelLabel } from '../../utils/synthesisModelLabel';
import './SynthesisModelChoice.css';

export function SynthesisWriterLine({ metadata }: { metadata: Record<string, unknown> | undefined }) {
  const model = metadata?.synthesis_model;
  if (typeof model !== 'string' || !model) return null;
  return <span className="synthesis-writer-line">Synthesis written by {synthesisModelLabel(model)}.</span>;
}
