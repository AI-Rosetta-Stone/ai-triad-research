// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194: an automatic save that failed is said where the work is, not only on the way out.

export function Unsaved({ show, what, onRetry }: { show: boolean; what: string; onRetry: () => void }) {
  if (!show) return null;
  return (
    <p className="topic-status topic-status--warning" role="alert">
      ⚠ Your latest {what} are not saved. <button type="button" className="btn" onClick={onRetry}>Try again</button>
    </p>
  );
}
