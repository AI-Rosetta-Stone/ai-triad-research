// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 (docs/ux/navigation-tool-memory.md sections 4 to 6): the gestures, tooltip and screen-reader text of ONE tool control, shared by
// the rail, the bottom nav and the More menu so the three surfaces behave the same. The navigation itself is activateTool.

import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { activateTool, createActivateDeps, isToolActive, isOnCollection } from '../../navigation/activateTool';
import { useTopic } from '../../topic/TopicProvider';
import { getToolState, subscribeToolMemory, toolMemoryVersion, TOOL_NAMES, isCollectionKey, type ToolId, type ToolState } from '../../navigation/toolMemory';
import { ToolContextMenu } from './ToolContextMenu';

const TITLE_MAX = 60;
/** Two keyboard activations of one control this close together are a double-activation (the keyboard's double-click). */
const KEY_DOUBLE_MS = 600;

const truncate = (text: string): string => (text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 1)}…` : text);

/** The tool's remembered state, re-read whenever the memory changes. */
export function useToolState(tool: ToolId): ToolState | undefined {
  useSyncExternalStore(subscribeToolMemory, toolMemoryVersion);
  return getToolState(tool);
}

export interface ToolActivation {
  active: boolean;
  /** The remembered instance's title (not on the tool's collection), or null. */
  instanceTitle: string | null;
  /** The tooltip (section 6), or undefined for the plain tool name. */
  tip: string | undefined;
  /** The attributes and handlers for the control. */
  props: {
    onClick: (e: MouseEvent<HTMLElement>) => void;
    onDoubleClick: () => void;
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
    onKeyUp: (e: KeyboardEvent<HTMLElement>) => void;
    onContextMenu: (e: MouseEvent<HTMLElement>) => void;
    'aria-describedby'?: string;
    'aria-keyshortcuts'?: string;
  };
  /** The hidden description and the context menu: render them next to the control. */
  extras: ReactNode;
  /** Goes to the collection and runs `after` (the More menu closes itself). */
  goToList: () => void;
}

export interface ToolActivationOptions {
  /** Runs before the tool is activated (closes an open panel). */
  before?: () => void;
  /** Runs after (the More menu closes itself). */
  after?: () => void;
  /** A click on the already active tool goes to its list whatever the pointer (the bottom nav is a touch surface: spec section 5). */
  activeClickGoesToList?: boolean;
}

export function useToolActivation(tool: ToolId, opts: ToolActivationOptions = {}): ToolActivation {
  const topic = useTopic();
  const state = useToolState(tool);
  const descId = useId();
  const lastKeyClick = useRef(0);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const name = TOOL_NAMES[tool];

  const active = isToolActive(tool);
  const onCollection = isOnCollection(tool);
  const instanceTitle = state && !isCollectionKey(state.placeKey) ? state.title : null;
  const onInstance = active && !onCollection;
  const returnsToInstance = !active && instanceTitle !== null;

  let tip: string | undefined;
  if (returnsToInstance) tip = `${name}: back to ${truncate(instanceTitle!)}. Double-click for the list.`;
  else if (onInstance) tip = `${name}. Double-click for the list.`;

  let description: string | null = null;
  if (returnsToInstance) description = `Returns to ${truncate(instanceTitle!)}. Press Shift+Enter for the list.`;
  else if (onInstance) description = 'Press Shift+Enter for the list.';

  const run = (mode: 'last' | 'collection') => {
    opts.before?.();
    activateTool(tool, mode, createActivateDeps(topic));
    opts.after?.();
  };
  const goToList = () => run('collection');

  const onClick = (e: MouseEvent<HTMLElement>) => {
    const keyboard = e.detail === 0;
    const now = Date.now();
    // A tap on the already active tool, when the pointer is coarse (touch), is the touch equivalent of the double-click.
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if (active && !onCollection && (coarse || opts.activeClickGoesToList) && !keyboard) { goToList(); return; }
    // Pressing Enter or Space twice quickly is a double-activation too (not the documented path, but it does the same).
    if (keyboard && now - lastKeyClick.current < KEY_DOUBLE_MS) { lastKeyClick.current = 0; goToList(); return; }
    if (keyboard) lastKeyClick.current = now;
    run('last');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.shiftKey && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      goToList();
    }
  };
  // Space clicks on key-up: a Shift+Space that went to the list must not also click.
  const onKeyUp = (e: KeyboardEvent<HTMLElement>) => {
    if (e.shiftKey && e.key === ' ') e.preventDefault();
  };
  const onContextMenu = (e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const keyOpened = e.clientX === 0 && e.clientY === 0;
    setMenu({ x: keyOpened ? rect.right : e.clientX, y: keyOpened ? rect.top : e.clientY });
  };

  const extras = (
    <>
      {description !== null && <span id={descId} className="sr-only">{description}</span>}
      {menu && (
        <ToolContextMenu
          toolName={name} x={menu.x} y={menu.y} disabled={active && onCollection}
          onGo={goToList} onClose={() => setMenu(null)}
        />
      )}
    </>
  );

  return {
    active,
    instanceTitle,
    tip,
    props: {
      onClick, onDoubleClick: goToList, onKeyDown, onKeyUp, onContextMenu,
      ...(description !== null ? { 'aria-describedby': descId, 'aria-keyshortcuts': 'Shift+Enter' } : {}),
    },
    extras,
    goToList,
  };
}
