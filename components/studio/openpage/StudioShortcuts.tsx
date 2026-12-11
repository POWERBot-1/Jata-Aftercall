"use client";

/**
 * Website Studio — keyboard shortcuts.
 *
 * Upstream has `useKeyboardShortcuts.ts` plus a `ShortcutsModal.tsx` cheat-sheet. JATA had the
 * undo/redo buttons but no way to discover or use them from the keyboard, which is the
 * difference between an editor that is pleasant for a power user and one that is merely
 * functional.
 *
 * The hook is deliberately conservative:
 *   - it never fires while the owner is typing in a field, so a `D` in a paragraph does not
 *     delete a block;
 *   - it never fires when a modifier the user did not intend is held, except the documented set;
 *   - every binding is listed in one table that both the hook and the cheat-sheet read, so the
 *     documentation cannot drift from the behaviour.
 */

import { useCallback, useEffect } from "react";

export type ShortcutBinding = {
  /** Lower-case `event.key`, or `"?"` for the cheat-sheet. */
  key: string;
  /** Exactly which modifiers must be true. Extra held modifiers cancel the match. */
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
  label: string;
  group: "Editing" | "Navigation" | "View";
  description: string;
};

export const STUDIO_SHORTCUTS: ReadonlyArray<ShortcutBinding> = [
  { key: "z", meta: true, label: "Ctrl/⌘ Z", group: "Editing", description: "Undo the last change" },
  { key: "z", meta: true, shift: true, label: "Ctrl/⌘ ⇧ Z", group: "Editing", description: "Redo" },
  { key: "y", meta: true, label: "Ctrl/⌘ Y", group: "Editing", description: "Redo (Windows)" },
  { key: "s", meta: true, label: "Ctrl/⌘ S", group: "Editing", description: "Save the draft" },
  { key: "d", meta: true, label: "Ctrl/⌘ D", group: "Editing", description: "Duplicate the selected block" },
  { key: "backspace", meta: true, label: "Ctrl/⌘ ⌫", group: "Editing", description: "Delete the selected block" },
  { key: "j", meta: true, label: "Ctrl/⌘ J", group: "View", description: "Open the site JSON drawer" },
  { key: "h", meta: true, label: "Ctrl/⌘ H", group: "View", description: "Open version history" },
  { key: "1", alt: true, label: "Alt 1", group: "View", description: "Desktop viewport" },
  { key: "2", alt: true, label: "Alt 2", group: "View", description: "Tablet viewport" },
  { key: "3", alt: true, label: "Alt 3", group: "View", description: "Mobile viewport" },
  { key: "p", alt: true, label: "Alt P", group: "View", description: "Toggle preview mode" },
  { key: "?", shift: true, label: "⇧ ?", group: "Navigation", description: "Show this cheat-sheet" },
  { key: "escape", label: "Esc", group: "Navigation", description: "Close a panel or clear the selection" },
];

export function shortcutMatches(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, binding: ShortcutBinding): boolean {
  const meta = event.metaKey || event.ctrlKey;
  return (
    event.key.toLowerCase() === binding.key &&
    meta === Boolean(binding.meta) &&
    event.shiftKey === Boolean(binding.shift) &&
    event.altKey === Boolean(binding.alt)
  );
}

/** True when the event target is a place where the user is typing and shortcuts must stand down. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || !(target as HTMLElement).tagName) return false;
  const element = target as HTMLElement;
  const tag = element.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  return element.isContentEditable === true;
}

export type ShortcutHandlers = Partial<Record<`on:${ShortcutBinding["key"]}`, () => void>> & {
  /** Fired for a binding that has no specific handler, for telemetry or a toast. */
  onUnhandled?: (binding: ShortcutBinding) => void;
};

/**
 * Attach the shortcut table to the document. Handlers are keyed by `on:<key>` and the same key
 * may appear twice (undo/redo differ by shift), so a handler receives the matched binding too.
 */
export function useStudioShortcuts(
  handlers: Partial<Record<string, (binding: ShortcutBinding) => void>> & { onUnhandled?: (binding: ShortcutBinding) => void },
  enabled = true,
): void {
  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (!enabled) return;
      if (isTypingTarget(event.target)) return;

      for (const binding of STUDIO_SHORTCUTS) {
        if (!shortcutMatches(event, binding)) continue;
        // The first match wins; keys that appear twice are disambiguated by modifiers above.
        const handler = handlers[binding.key];
        if (handler) {
          event.preventDefault();
          handler(binding);
        } else {
          handlers.onUnhandled?.(binding);
        }
        return;
      }
    },
    [handlers, enabled],
  );

  useEffect(() => {
    if (!enabled) return;
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [enabled, handleKeyDown]);
}

export function StudioShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  const groups: Array<ShortcutBinding["group"]> = ["Editing", "View", "Navigation"];
  return (
    <div className="studio-modal" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" data-testid="studio-shortcuts">
      <div className="studio-modal__scrim" onClick={onClose} aria-hidden />
      <section className="studio-modal__sheet">
        <header className="studio-panel__head">
          <h2 className="studio-panel__title">Keyboard shortcuts</h2>
          <button type="button" className="studio-icon-btn" onClick={onClose} aria-label="Close shortcuts">
            ×
          </button>
        </header>
        <div className="studio-shortcut-groups">
          {groups.map((group) => (
            <div key={group} className="studio-shortcut-group">
              <h3 className="studio-eyebrow">{group}</h3>
              <dl>
                {STUDIO_SHORTCUTS.filter((binding) => binding.group === group).map((binding) => (
                  <div key={`${group}:${binding.label}`} className="studio-shortcut-row">
                    <dt>
                      <kbd>{binding.label}</kbd>
                    </dt>
                    <dd>{binding.description}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        <p className="studio-panel__hint">
          Shortcuts pause while you are typing in a field, so a letter in your copy never deletes a block.
        </p>
      </section>
    </div>
  );
}
