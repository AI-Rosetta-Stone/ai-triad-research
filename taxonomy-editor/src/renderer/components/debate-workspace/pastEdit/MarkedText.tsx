// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: one side of a word-by-word comparison. Removed words are <del>, added words <ins>, so the difference is not colour alone.

import type { DiffPart } from './pastEditModel';

export function MarkedText({ parts, mark }: { parts: DiffPart[]; mark: 'del' | 'ins' }) {
  const Mark = mark;
  return (
    <>
      {parts.map((part, i) => {
        if (!part.changed) return <span key={i}>{part.text}</span>;
        const word = part.text.trimEnd();
        return <span key={i}><Mark>{word}</Mark>{part.text.slice(word.length)}</span>;
      })}
    </>
  );
}
