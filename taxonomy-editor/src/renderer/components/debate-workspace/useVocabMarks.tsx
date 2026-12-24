// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1605: the statement card's vocabulary marks: the renderer for getDebateMarkdownComponents, and the focus request that
// 'See other perspectives' sends to the Vocabulary view.

import { useCallback, useState } from 'react';
import type { VocabMark as VocabMarkInfo } from '../../utils/vocabularyAnnotations';
import { useSpeakerCamp } from '../shared/CampGlyph';
import { VocabMark } from './VocabMark';

export interface VocabFocus { term: string; nonce: number }

export function useVocabMarks(speaker: string | null | undefined, showVocabulary: () => void): { vocabFocus: VocabFocus | null; renderVocabMark: (m: VocabMarkInfo) => React.ReactNode } {
  const speakerCamp = useSpeakerCamp();
  const speakerPov = speaker && speakerCamp(speaker) ? speaker : undefined;
  const [vocabFocus, setVocabFocus] = useState<VocabFocus | null>(null);
  const seeOthers = useCallback((term: string) => {
    setVocabFocus(prev => ({ term, nonce: (prev?.nonce ?? 0) + 1 }));
    showVocabulary();
  }, [showVocabulary]);
  const renderVocabMark = useCallback((m: VocabMarkInfo) => <VocabMark key={m.key} info={m} speakerPov={speakerPov} onSeeOthers={seeOthers} />, [speakerPov, seeOthers]);
  return { vocabFocus, renderVocabMark };
}
