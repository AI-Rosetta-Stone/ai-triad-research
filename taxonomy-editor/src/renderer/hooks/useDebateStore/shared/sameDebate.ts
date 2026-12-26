// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3420: the claim step runs in the background, so the reader can open another debate before it ends. Claim ids (`AN-1`, ...)
// repeat in every debate, so anything it wrote then would land on the other debate's claim. This hands the step a `get` and `set`
// that stop seeing and writing the open debate once it is no longer the one the step started in. They stay stopped if the reader
// comes back: what was skipped is missing, so a later write by claim id could land on a claim that was never added.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

export function sameDebateOnly(get: () => any, set: (partial: any) => void): { get: () => any; set: (partial: any) => void } {
  const started: string | undefined = get().activeDebate?.id;
  let left = false;
  const gone = (): boolean => {
    if (!left && get().activeDebate?.id !== started) {
      left = true;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: started, message: 'Another debate was opened; the rest of this claim step is not written' });
      console.warn(`[AN] WARN debate ${started} is no longer open; the rest of its claim step is not written`);
    }
    return left;
  };
  return {
    get: () => (gone() ? { ...get(), activeDebate: null, saveDebate: async () => {}, addTranscriptEntry: () => {} } : get()),
    set: (partial) => {
      if (!gone() || !partial || !('activeDebate' in partial)) { set(partial); return; }
      const { activeDebate: _stale, ...rest } = partial;
      set(rest);
    },
  };
}
