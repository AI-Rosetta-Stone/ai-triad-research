// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { createContext } from 'react';

/** In-debate find state for the panel (spec §12): offsets are per keyed text, see synthesisFind.ts. Shared by the panel and the Why tab (t/1699). */
export interface PanelFind { query: string; current: number; offsets: Map<string, number> }
export const FindContext = createContext<PanelFind | null>(null);
