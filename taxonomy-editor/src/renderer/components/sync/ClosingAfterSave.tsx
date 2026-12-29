// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3708 (t/3709): the desktop holds its close until a running save is done; this says why the window is still here.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import './ClosingAfterSave.css';

export function ClosingAfterSave() {
  const [closing, setClosing] = useState(false);
  useEffect(() => api.onClosingAfterSave?.(() => setClosing(true)), []);
  return <div role="status" className={closing ? 'closing-after-save' : undefined}>{closing ? 'Saving, then closing…' : ''}</div>;
}
