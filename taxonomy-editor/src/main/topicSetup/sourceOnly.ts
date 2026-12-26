// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3469: creating and setting up a topic needs the app started from its source code: the steps run PowerShell and TypeScript
// that a packaged copy does not carry. Asked once, here; a finished topic is not affected.

import { app } from 'electron';

export const isSetupSourceOnly = (): boolean => app.isPackaged === true;
/** For a call that arrives anyway; the screens say their own words. */
export const SOURCE_ONLY = 'This installed copy of the app cannot create or set up topics. Start the app from its source code instead.';
