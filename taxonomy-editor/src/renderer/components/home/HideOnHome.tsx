// t/1491 (t/1487): Home's status strip replaces the stacked guest and free-tier notices, and WhatsNewToast waits until the
// visitor leaves Home. Wrapping them here keeps the condition out of App's own complexity count. Other pages are unchanged.
import type { ReactNode } from 'react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';

export function HideOnHome({ children }: { children: ReactNode }) {
  const onHome = useTaxonomyStore(s => s.activeTab === 'rosetta-stone');
  return onHome ? null : <>{children}</>;
}
