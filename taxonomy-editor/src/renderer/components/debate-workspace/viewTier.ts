// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { createContext } from 'react';

/** t/1768: the text length the current view sets for statements (Brief view: 'brief', Transcript view: 'detailed'); null outside the workspace. */
export const ViewTierContext = createContext<'brief' | 'detailed' | null>(null);
