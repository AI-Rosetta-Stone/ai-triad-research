// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 (docs/ux/navigation-tool-memory.md section 4): the context menu of a tool (right-click, the Menu key, Shift+F10) has ONE item,
// "Go to {Tool} list", disabled when the tool is already on its list. Escape and an outside press close it; focus goes to the item.

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import './ToolContextMenu.css';

interface ToolContextMenuProps {
  toolName: string;
  /** Where the menu opens (viewport px): the pointer, or the control's corner for a key-opened menu. */
  x: number;
  y: number;
  disabled: boolean;
  onGo: () => void;
  onClose: () => void;
}

export function ToolContextMenu({ toolName, x, y, disabled, onGo, onClose }: ToolContextMenuProps) {
  const itemRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { itemRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const onPress = (e: MouseEvent | TouchEvent) => {
      if (!(e.target instanceof Node) || !itemRef.current?.parentElement?.contains(e.target)) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onPress);
    window.addEventListener('touchstart', onPress);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onPress);
      window.removeEventListener('touchstart', onPress);
    };
  }, [onClose]);
  return createPortal(
    // eslint-disable-next-line local/no-inline-style -- the position is the pointer's (or the control's) measured screen position
    <div className="tool-context-menu" role="menu" aria-label={`${toolName} menu`} style={{ left: x, top: y }}>
      <button
        ref={itemRef}
        type="button"
        role="menuitem"
        className="tool-context-menu-item"
        aria-disabled={disabled ? 'true' : undefined}
        onClick={() => { if (disabled) return; onGo(); onClose(); }}
      >
        Go to {toolName} list
      </button>
    </div>,
    document.body,
  );
}
