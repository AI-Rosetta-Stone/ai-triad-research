// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { PerspectiveProfileDialog } from './PerspectiveProfileDialog';
import { closePerspectiveProfile, usePerspectiveProfileRequest } from './openPerspectiveProfile';

/** Mounted once in App: renders the single Perspective profile dialog for the latest openPerspectiveProfile() call. */
export function PerspectiveProfileHost() {
  const req = usePerspectiveProfileRequest();
  if (!req) return null;
  return <PerspectiveProfileDialog key={req.camp} camp={req.camp} initialVariant={req.variant} onClose={closePerspectiveProfile} />;
}
