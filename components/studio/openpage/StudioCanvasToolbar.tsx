"use client";

/**
 * Website Studio — canvas toolbar.
 *
 * Upstream's `src/editor/CanvasToolbar.tsx` puts the viewport switch, preview toggle and
 * selection actions next to the canvas. JATA's studio spread these across the header, so an
 * owner changing a mobile layout had to hunt for the control and could not see at a glance
 * which viewport they were editing.
 *
 * The toolbar is a single row that answers three questions immediately: what am I editing,
 * how big is it, and what can I do to the current selection.
 */

import { Copy, Eye, EyeOff, Monitor, Smartphone, Tablet, Trash2, type LucideIcon } from "lucide-react";

export type StudioViewport = "desktop" | "tablet" | "mobile";

export const STUDIO_VIEWPORTS: ReadonlyArray<{
  key: StudioViewport;
  label: string;
  shortcut: string;
  width: number;
  icon: LucideIcon;
}> = [
  { key: "desktop", label: "Desktop", shortcut: "Alt 1", width: 1280, icon: Monitor },
  { key: "tablet", label: "Tablet", shortcut: "Alt 2", width: 834, icon: Tablet },
  { key: "mobile", label: "Mobile", shortcut: "Alt 3", width: 390, icon: Smartphone },
];

export type StudioCanvasToolbarProps = {
  viewport: StudioViewport;
  onViewportChange: (viewport: StudioViewport) => void;
  previewing: boolean;
  onTogglePreview: () => void;
  /** Null when nothing is selected — the selection actions then disable rather than vanish. */
  selectedBlockLabel: string | null;
  onDuplicate: () => void;
  onDelete: () => void;
  /** Locked while a save or generation is in flight. */
  disabled?: boolean;
};

export function StudioCanvasToolbar({
  viewport,
  onViewportChange,
  previewing,
  onTogglePreview,
  selectedBlockLabel,
  onDuplicate,
  onDelete,
  disabled = false,
}: StudioCanvasToolbarProps) {
  const selectionDisabled = disabled || !selectedBlockLabel;

  return (
    <div className="studio-canvas-toolbar" role="toolbar" aria-label="Canvas controls" data-testid="studio-canvas-toolbar">
      <div className="studio-toolbar-group" role="group" aria-label="Viewport">
        {STUDIO_VIEWPORTS.map((entry) => {
          const Icon = entry.icon;
          const active = viewport === entry.key;
          return (
            <button
              key={entry.key}
              type="button"
              className="studio-toolbar-btn"
              data-active={active}
              aria-pressed={active}
              title={`${entry.label} (${entry.shortcut})`}
              onClick={() => onViewportChange(entry.key)}
            >
              <Icon size={14} aria-hidden />
              <span>{entry.label}</span>
            </button>
          );
        })}
      </div>

      <div className="studio-toolbar-divider" aria-hidden />

      <div className="studio-toolbar-group">
        <button
          type="button"
          className="studio-toolbar-btn"
          data-active={previewing}
          aria-pressed={previewing}
          title="Preview (Alt P)"
          onClick={onTogglePreview}
        >
          {previewing ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
          <span>{previewing ? "Exit preview" : "Preview"}</span>
        </button>
      </div>

      <div className="studio-toolbar-divider" aria-hidden />

      <div className="studio-toolbar-group studio-toolbar-group--selection">
        <span className="studio-toolbar-selection" aria-live="polite">
          {selectedBlockLabel ?? "Nothing selected"}
        </span>
        <button
          type="button"
          className="studio-toolbar-btn"
          onClick={onDuplicate}
          disabled={selectionDisabled}
          title="Duplicate block (Ctrl/⌘ D)"
        >
          <Copy size={14} aria-hidden />
          <span>Duplicate</span>
        </button>
        <button
          type="button"
          className="studio-toolbar-btn studio-toolbar-btn--danger"
          onClick={onDelete}
          disabled={selectionDisabled}
          title="Delete block (Ctrl/⌘ ⌫)"
        >
          <Trash2 size={14} aria-hidden />
          <span>Delete</span>
        </button>
      </div>
    </div>
  );
}
