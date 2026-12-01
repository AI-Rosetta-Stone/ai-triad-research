// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useFeatureFlagStore } from './useFeatureFlags';
import { useAuthStatus } from './useAuthStatus';

/** t/961, t/968: true when the viewer is anonymous and the `anon-debates` flag is OFF, so no surface should create a
 *  debate (the server would refuse the first AI call after an empty shell was saved). The flag comes from the store the
 *  client already loads at boot (/api/flags). Strictly `false`: a failed fetch sets loaded with no flags, which is
 *  unknown, not OFF (Quality t/961), so nothing is blocked on a guess. */
export function useAnonDebatesOff(): boolean {
  const auth = useAuthStatus();
  const loaded = useFeatureFlagStore(s => s.loaded);
  const flag = useFeatureFlagStore(s => s.flags['anon-debates']);
  return auth?.anonymous === true && loaded && flag === false;
}
