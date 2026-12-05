// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1186 (PI: Help always on the navigation bar; Design t/1186#3): where there is no left rail (phone, large phone, tablet),
// Help is a 44 x 44 icon at the right end of the location bar, the page's header bar, visible without opening any menu, in
// both views, signed in or not. The same icon as the rail's Help. Not gated by anything; the More sheet carries no Help row.

import { useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { HelpDialog } from '../settings/HelpDialog';

export function MobileHelpButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="nav-locbar-btn nav-locbar-help" aria-label="Help" onClick={() => setOpen(true)}>
        <CircleHelp aria-hidden="true" />
      </button>
      {open && <HelpDialog onClose={() => setOpen(false)} />}
    </>
  );
}
