// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019 (Design): what was just recorded, said on the screen the author lands on.

export interface RecordedAnswer { line: string; onUndo: () => void }

export function Recorded({ line, onUndo }: RecordedAnswer) {
  return (
    <div className="dr-next">
      <span role="status">{line}</span>{' '}
      <button type="button" className="dp-link" onClick={onUndo}>Undo</button>
    </div>
  );
}
