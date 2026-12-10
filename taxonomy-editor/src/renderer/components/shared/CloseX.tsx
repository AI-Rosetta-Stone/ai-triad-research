// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1825 (PI request, t/1824): popover cards and tooltips close with an × icon, not a 'Close' text button. One shared button, styled like the example-notice
// dismiss X (t/1793): no background or border, 28 px on a mouse and 44 px on a touch screen. The accessible name stays 'Close' by default.

import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { X } from 'lucide-react';
import './CloseX.css';

export interface CloseXProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'type' | 'children'> {
  onClose: () => void;
  /** The tooltip and the accessible name. */
  label?: string;
}

export const CloseX = forwardRef<HTMLButtonElement, CloseXProps>(function CloseX({ onClose, label = 'Close', className, ...rest }, ref) {
  return (
    <button ref={ref} type="button" className={`close-x${className ? ` ${className}` : ''}`} aria-label={label} title={label} onClick={onClose} {...rest}>
      <X aria-hidden="true" />
    </button>
  );
});
