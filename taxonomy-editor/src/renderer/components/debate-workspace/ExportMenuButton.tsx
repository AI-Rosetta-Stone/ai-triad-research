// The debate's Export menu: one button that opens the format list. Used by the debate toolbar and, since t/1013, by the
// anonymous save-failed banner (which opens the menu upward: the banner sits at the bottom of the window).
import { useEffect, useRef, useState } from 'react';
import '../debate/ExportDropdown.css';
import './ExportMenuButton.css';

/** The debate's export formats; the toolbar's More menu (t/1316) lists the same ones. */
export const EXPORT_FORMATS_INLINE = [
  { id: 'json', label: 'JSON' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'text', label: 'Plain Text' },
  { id: 'pdf', label: 'PDF' },
  { id: 'package', label: 'Package (ZIP)' },
];

export function ExportMenuButton({ onExport, menuUp = false, className = 'btn btn-sm' }: {
  onExport: (format: string) => void;
  menuUp?: boolean;
  className?: string;
}) {
  const [showMenu, setShowMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setShowMenu(false);
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [showMenu]);

  return (
    <div ref={ref} className={menuUp ? 'export-menu-wrap' : 'export-menu-wrap export-menu-wrap-end'}>
      <button type="button" className={className} onClick={() => setShowMenu(!showMenu)} title="Export debate" aria-expanded={showMenu}>
        Export &#9662;
      </button>
      {showMenu && (
        <div className={menuUp ? 'export-format-menu export-format-menu-up' : 'export-format-menu'}>
          {EXPORT_FORMATS_INLINE.map(f => (
            <button
              key={f.id}
              type="button"
              className="export-format-item"
              onClick={() => { onExport(f.id); setShowMenu(false); }}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
