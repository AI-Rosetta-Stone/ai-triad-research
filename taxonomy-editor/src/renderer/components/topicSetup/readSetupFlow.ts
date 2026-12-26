// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The setup progress, as the screens and the draft save read it.

import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { SetupFlow } from './setupTypes';
import { whenDraftSaved } from './useTopicStep';

const UNREADABLE = 'The setup progress for this topic could not be read.';

/** `flow` is null both before the first step is saved and while nothing has been read; `loaded` tells them apart. */
export async function readSetupFlow(): Promise<{ flow: SetupFlow | null; problem: string | null }> {
  try {
    await whenDraftSaved(); // t/3514: a read beside a save answers with the text from before it
    const found = await api.readTopicSetupFlow();
    if (found.state === 'ok') return { flow: found.flow, problem: null };
    return { flow: null, problem: found.state === 'invalid' ? found.problem : null };
  } catch (err) {
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'error', message: UNREADABLE, error: { name: e.name, message: e.message, stack: e.stack } });
    return { flow: null, problem: UNREADABLE };
  }
}
