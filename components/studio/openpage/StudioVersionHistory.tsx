"use client";

/**
 * Website Studio — version history.
 *
 * Upstream's `src/editor/VersionHistory.tsx` restores a snapshot from a client-side list. JATA
 * already stores every publication as an `ExperienceVersion` row and every draft change as an
 * `ExperienceDraftRevision`; this panel is the missing view onto that data.
 *
 * Two behaviours matter more than the list itself:
 *
 *   - Restoring is a *draft* operation. It never publishes. The owner restores, previews, and
 *     publishes deliberately, which is the separation the whole product is built on.
 *   - Restoring is optimistic-concurrency guarded. `expectedDraftVersion` is sent with the
 *     request so a restore that races another window becomes a visible conflict instead of a
 *     silent overwrite of someone else's work.
 */

import { useCallback, useEffect, useState } from "react";
import { History, Loader2, RotateCcw, X } from "lucide-react";
import { formatDateTime } from "@/lib/dateFormat";

export type StudioVersion = {
  id: string;
  version: number;
  themeKey: string;
  categoryKey: string;
  publishedAt: string;
  note: string | null;
};

export type VersionHistoryPanelProps = {
  businessId: string;
  /** The draft version the editor is currently showing, sent as the conflict guard. */
  draftVersion: number;
  open: boolean;
  onClose: () => void;
  /** Called after a successful restore so the editor can reload the restored draft. */
  onRestored: (result: { draftVersion: number }) => void;
  /** Injected for tests; defaults to the real API. */
  fetchImpl?: typeof fetch;
};

// Formatting goes through lib/dateFormat, never `toLocaleString` directly. In a client
// component the runtime locale and time zone are not the server's, so a direct call renders
// one string on the server and another after hydration. tests/unit/hydration-determinism
// enforces this repo-wide.
function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return formatDateTime(date, "Unknown date");
}

export function VersionHistoryPanel({
  businessId,
  draftVersion,
  open,
  onClose,
  onRestored,
  fetchImpl,
}: VersionHistoryPanelProps) {
  const [versions, setVersions] = useState<StudioVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!open || !businessId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await (fetchImpl ?? fetch)(
        `/api/experience/versions?businessId=${encodeURIComponent(businessId)}`,
        { credentials: "same-origin" },
      );
      const body = (await response.json().catch(() => ({}))) as { versions?: StudioVersion[]; error?: string };
      if (!response.ok) throw new Error(body.error ?? "Your published versions could not be loaded.");
      setVersions(Array.isArray(body.versions) ? body.versions : []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Your published versions could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [open, businessId, fetchImpl]);

  useEffect(() => {
    void load();
  }, [load]);

  async function restore(version: number) {
    setRestoring(version);
    setError(null);
    setNotice(null);
    try {
      const response = await (fetchImpl ?? fetch)("/api/experience/versions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ businessId, version, expectedDraftVersion: draftVersion }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        draftVersion?: number;
      };
      if (!response.ok) {
        // A conflict is an outcome, not a crash: say precisely what to do about it.
        if (body.code === "draft_version_conflict") {
          throw new Error("Your website changed in another window, so nothing was restored. Reload, then try again.");
        }
        throw new Error(body.error ?? "That version could not be restored.");
      }
      setNotice(`Version ${version} was restored into your draft. Review it, then publish when you are ready.`);
      onRestored({ draftVersion: typeof body.draftVersion === "number" ? body.draftVersion : draftVersion + 1 });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That version could not be restored.");
    } finally {
      setRestoring(null);
    }
  }

  if (!open) return null;

  return (
    <aside
      className="studio-panel"
      aria-label="Version history"
      data-testid="studio-version-history"
    >
      <header className="studio-panel__head">
        <div>
          <p className="studio-eyebrow">History</p>
          <h2 className="studio-panel__title">
            <History size={15} aria-hidden /> Published versions
          </h2>
        </div>
        <button type="button" className="studio-icon-btn" onClick={onClose} aria-label="Close version history">
          <X size={15} />
        </button>
      </header>

      <p className="studio-panel__hint">
        Restoring puts a version back into your draft. Nothing goes live until you publish, so you can always
        change your mind.
      </p>

      {loading ? (
        <p className="studio-panel__state">
          <Loader2 size={14} className="studio-spin" aria-hidden /> Loading versions…
        </p>
      ) : versions.length === 0 && !error ? (
        <p className="studio-panel__state">
          No published versions yet. Your first publish creates one, and you can return here afterwards.
        </p>
      ) : (
        <ul className="studio-version-list">
          {versions.map((entry) => (
            <li key={entry.id} className="studio-version-row">
              <div className="studio-version-row__meta">
                <span className="studio-version-row__number">Version {entry.version}</span>
                <span className="studio-version-row__when">{formatWhen(entry.publishedAt)}</span>
                <span className="studio-version-row__theme">
                  {entry.themeKey} · {entry.categoryKey}
                </span>
                {entry.note ? <span className="studio-version-row__note">{entry.note}</span> : null}
              </div>
              <button
                type="button"
                className="studio-btn studio-btn--ghost"
                onClick={() => void restore(entry.version)}
                disabled={restoring !== null}
                aria-label={`Restore version ${entry.version} into the draft`}
              >
                {restoring === entry.version ? (
                  <Loader2 size={13} className="studio-spin" aria-hidden />
                ) : (
                  <RotateCcw size={13} aria-hidden />
                )}
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}

      {notice ? (
        <p className="studio-panel__notice" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="studio-panel__error" role="alert">
          {error}
        </p>
      ) : null}
    </aside>
  );
}
