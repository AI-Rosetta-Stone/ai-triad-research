// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1430 (Design p/14#347): a segment button of the View control that shows its one-line hint on hover AND on keyboard focus,
// below the button, through the nav rail's hint card (useRailHint). The same text is the button's aria-description, so the card is
// a visual aid only. A hook per button, hence a component rather than a map callback.

import type { ButtonHTMLAttributes, Ref } from 'react';
import { useRailHint } from '../shared/useRailHint';

export function HintedSegment({ hint, buttonRef, children, onKeyDown, ...rest }: {
  hint: string; buttonRef?: Ref<HTMLButtonElement>;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const { handlers, card } = useRailHint(hint, 'below');
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-description={hint}
      {...rest}
      onMouseEnter={handlers.onMouseEnter}
      onMouseLeave={handlers.onMouseLeave}
      onFocus={handlers.onFocus}
      onBlur={handlers.onBlur}
      onKeyDown={(e) => { handlers.onKeyDown(e); onKeyDown?.(e); }}
    >
      {children}
      {card}
    </button>
  );
}
