// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2526 (Design t/2526#2): the seam for step B's 'What they said' (the statements per camp behind a point). It renders nothing now and
// reserves no space; step B turns it into a disclosure below the point's meta line.

import type { AgreementPointView } from '@lib/debate/synthesisView';

export function CommonGroundSaid(_props: { point: AgreementPointView }): null {
  return null;
}
