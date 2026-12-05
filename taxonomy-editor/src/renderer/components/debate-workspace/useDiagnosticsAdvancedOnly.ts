// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1212 (Quality, #5912 review): the Diagnostics toggle is in the header's More menu in the Advanced view only, but the mode
// itself is debate-store state. Switching to Simple while it is on would leave click-to-inspect on with no visible toggle,
// so it is turned off when the view leaves Advanced.

import { useEffect } from 'react';

export function useDiagnosticsAdvancedOnly(advanced: boolean, diagnosticsEnabled: boolean, toggleDiagnostics: () => void): void {
  useEffect(() => {
    if (!advanced && diagnosticsEnabled) toggleDiagnostics();
  }, [advanced, diagnosticsEnabled, toggleDiagnostics]);
}
