"use client";

/**
 * Website Studio — JSON drawer.
 *
 * Upstream's `src/editor/JsonDrawer.tsx` lets a power user inspect and paste the whole site
 * config. The value is real (bulk edits, diffing, copying a layout between businesses), and so
 * is the risk: pasting arbitrary JSON directly into a saved site is the easiest way to corrupt
 * one.
 *
 * This version keeps the capability and removes the risk by making the drawer *read by default*:
 * editing is an explicit unlock, the pasted text is validated before it is applied, and a parse
 * or shape failure leaves the current document untouched and shows what was wrong.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, ClipboardCopy, Code2, Unlock, X } from "lucide-react";

export type JsonDrawerProps = {
  open: boolean;
  onClose: () => void;
  /** The current document, already serialised by the caller's canonical writer. */
  value: unknown;
  /** Validate and apply edited JSON. Must throw/return an error string to reject. */
  onApply: (parsed: unknown) => { ok: true } | { ok: false; error: string };
  /** Read-only until the owner unlocks it, so a stray paste cannot damage a live site. */
  defaultEditable?: boolean;
};

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "{}";
  }
}

export function StudioJsonDrawer({ open, onClose, value, onApply, defaultEditable = false }: JsonDrawerProps) {
  const canonical = useMemo(() => stringify(value), [value]);
  const [draft, setDraft] = useState(canonical);
  const [editable, setEditable] = useState(defaultEditable);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [applied, setApplied] = useState(false);

  // Re-sync whenever the underlying document changes or the drawer is re-opened, so a stale
  // buffer can never be applied over newer work.
  useEffect(() => {
    if (open) {
      setDraft(canonical);
      setError(null);
      setApplied(false);
      setEditable(defaultEditable);
    }
  }, [open, canonical, defaultEditable]);

  const dirty = draft !== canonical;

  const apply = useCallback(() => {
    setApplied(false);
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? `That is not valid JSON: ${caught.message}`
          : "That is not valid JSON. Nothing was changed.",
      );
      return;
    }
    const result = onApply(parsed);
    if (result.ok === false) {
      setError(`${result.error} Nothing was changed.`);
      return;
    }
    setError(null);
    setApplied(true);
  }, [draft, onApply]);

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("Your browser blocked clipboard access. Select the text and copy it manually.");
    }
  }, [draft]);

  if (!open) return null;

  return (
    <div className="studio-drawer" role="dialog" aria-modal="true" aria-label="Site JSON" data-testid="studio-json-drawer">
      <div className="studio-drawer__scrim" onClick={onClose} aria-hidden />
      <section className="studio-drawer__sheet">
        <header className="studio-panel__head">
          <div>
            <p className="studio-eyebrow">Advanced</p>
            <h2 className="studio-panel__title">
              <Code2 size={15} aria-hidden /> Site JSON
            </h2>
          </div>
          <div className="studio-drawer__actions">
            <button type="button" className="studio-btn studio-btn--ghost" onClick={() => void copy()}>
              {copied ? <Check size={13} aria-hidden /> : <ClipboardCopy size={13} aria-hidden />}
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              className="studio-btn studio-btn--ghost"
              onClick={() => setEditable((current) => !current)}
              aria-pressed={editable}
            >
              <Unlock size={13} aria-hidden /> {editable ? "Editing unlocked" : "Unlock to edit"}
            </button>
            <button type="button" className="studio-icon-btn" onClick={onClose} aria-label="Close JSON drawer">
              <X size={15} />
            </button>
          </div>
        </header>

        <p className="studio-panel__hint">
          This is the exact document your site is built from. Copy it to back up a layout, or unlock it to paste a
          layout in. A paste is validated before it is used, so an invalid document changes nothing.
        </p>

        <textarea
          className="studio-json-textarea"
          aria-label="Site JSON"
          value={draft}
          readOnly={!editable}
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
            setApplied(false);
          }}
          rows={26}
        />

        {error ? (
          <p className="studio-panel__error" role="alert">
            <AlertTriangle size={14} aria-hidden /> {error}
          </p>
        ) : null}
        {applied ? (
          <p className="studio-panel__notice" role="status">
            <Check size={14} aria-hidden /> Applied. Undo is available if that was not what you meant.
          </p>
        ) : null}

        <footer className="studio-drawer__footer">
          <span className="studio-panel__hint">
            {editable ? (dirty ? "Unapplied changes" : "No changes") : "Read-only"}
          </span>
          <div className="studio-drawer__actions">
            <button
              type="button"
              className="studio-btn studio-btn--ghost"
              onClick={() => {
                setDraft(canonical);
                setError(null);
                setApplied(false);
              }}
              disabled={!dirty}
            >
              Discard
            </button>
            <button
              type="button"
              className="studio-btn studio-btn--primary"
              onClick={apply}
              disabled={!editable || !dirty}
            >
              Apply JSON
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
