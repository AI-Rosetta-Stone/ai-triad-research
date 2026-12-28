// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565, t/3592: a button that puts other text in the box, asking first, beside itself, when that would replace the person's edit.

import { useEffect, useRef, useState } from 'react';
import { scrollWithin } from '../../../utils/scrollWithin';

interface Props {
  label: string;
  /** Asked only when `edited`. */
  question: string;
  edited: boolean;
  disabled?: boolean;
  onReplace: () => void;
}

export function ReplaceButton({ label, question, edited, disabled, onReplace }: Props) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const ask = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!asking) return;
    scrollWithin(ask.current, { block: 'center' });
    keep.current?.focus({ preventScroll: true });
  }, [asking]);
  const answer = (replace: boolean) => {
    if (replace) onReplace();
    setAsking(false);
    button.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button type="button" ref={button} className="btn" disabled={disabled} onClick={() => edited ? setAsking(true) : onReplace()}>{label}</button>
      {asking && (
        <div ref={ask} className="past-edit-banner" role="alertdialog" aria-label="Replace your edited text?">
          <strong>{question}</strong>
          <div className="past-edit-row">
            <button type="button" className="btn" onClick={() => answer(true)}>Replace</button>
            <button type="button" ref={keep} className="btn" onClick={() => answer(false)}>Keep my text</button>
          </div>
        </div>
      )}
    </>
  );
}
