"use client";

/**
 * Private Draft vs Live Website Preview (OpenPage Website Studio).
 *
 * All authenticated, authorized business owners/editors can preview their private draft
 * across Mobile, Tablet, and Desktop widths before paying. Draft revision restore works
 * before payment (updates draft only); live publication rollback requires active Website Studio
 * entitlement and is strictly verified server-side.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatDateTime } from "@/lib/dateFormat";

const DEVICES = [
  { id: "mobile", label: "Mobile", width: 390, height: 780 },
  { id: "tablet", label: "Tablet", width: 834, height: 900 },
  { id: "desktop", label: "Desktop", width: 1280, height: 860 },
] as const;

type Device = (typeof DEVICES)[number]["id"];

type VersionRow = {
  version: number;
  kind: "publication" | "revision";
  publishedAt: string | null;
  label: string;
};

export function PreviewClient({
  businessId,
  websiteId = "",
  slug,
  draftVersion,
  publishedVersion,
  entitled = false,
  upgradeUrl,
  draftValidationError = null,
}: {
  businessId: string;
  websiteId?: string;
  slug: string;
  draftVersion: number;
  publishedVersion: number;
  entitled?: boolean;
  upgradeUrl?: string;
  draftValidationError?: string | null;
}) {
  const router = useRouter();
  const [device, setDevice] = useState<Device>("desktop");
  const [mode, setMode] = useState<"draft" | "live">("draft");
  const [nonce, setNonce] = useState(0);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<{ status?: number; text: string } | null>(null);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string; upgradeUrl?: string } | null>(null);

  const resolvedUpgradeUrl = upgradeUrl || `/dashboard/subscription?businessId=${encodeURIComponent(businessId)}`;
  const active = DEVICES.find((entry) => entry.id === device) || DEVICES[0];
  const canViewLive = publishedVersion > 0;
  const effectiveMode = mode === "live" && !canViewLive ? "draft" : mode;
  const src = effectiveMode === "draft" ? `/b/${slug}?preview=draft&v=${nonce}` : `/b/${slug}?v=${nonce}`;

  const loadHistory = useCallback(async () => {
    if (!websiteId) {
      setVersions([]);
      setHistoryLoading(false);
      return;
    }
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const response = await fetch(`/api/studio/openpage/document?websiteId=${encodeURIComponent(websiteId)}`, {
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401) {
          setHistoryError({ status: 401, text: "Your session expired. Please sign in again to inspect your private draft." });
        } else if (response.status === 403) {
          setHistoryError({ status: 403, text: "You do not have permission to preview this business's website." });
        } else {
          setHistoryError({ status: response.status, text: typeof data.error === "string" ? data.error : "Could not load draft history right now." });
        }
        setVersions([]);
        return;
      }
      const doc = data.document;
      const pubs: VersionRow[] = Array.isArray(doc?.publications)
        ? doc.publications.map((p: { version: number; publishedAt?: string | null; note?: string | null }) => ({
            version: p.version,
            kind: "publication" as const,
            publishedAt: p.publishedAt ?? null,
            label: `Published v${p.version}${p.note ? ` · ${p.note}` : ""}`,
          }))
        : [];
      const revs: VersionRow[] = Array.isArray(doc?.revisions)
        ? doc.revisions.slice(0, 12).map((r: { draftVersion: number; createdAt?: string | null; source?: string }) => ({
            version: r.draftVersion,
            kind: "revision" as const,
            publishedAt: r.createdAt ?? null,
            label: `Draft revision v${r.draftVersion}${r.source ? ` (${r.source.toLowerCase().replace(/_/g, " ")})` : ""}`,
          }))
        : [];
      setVersions(pubs.length > 0 ? [...pubs, ...revs] : revs);
    } catch {
      setHistoryError({ text: "Network error while loading draft history. Check your connection and retry." });
      setVersions([]);
    } finally {
      setHistoryLoading(false);
    }
  }, [websiteId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, nonce]);

  useEffect(() => {
    setFrameLoaded(false);
    setFrameError(null);
  }, [src]);

  async function restore(entry: VersionRow) {
    if (!websiteId) return;
    setRestoring(true);
    setMessage(null);
    try {
      const payload =
        entry.kind === "publication"
          ? {
              websiteId,
              targetVersion: entry.version,
              expectedPublishedVersion: publishedVersion,
            }
          : {
              websiteId,
              targetDraftVersion: entry.version,
              expectedDraftVersion: draftVersion,
            };

      const response = await fetch("/api/studio/openpage/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return setMessage({
          tone: "error",
          text:
            response.status === 401
              ? "Your session expired. Sign in again to restore a version."
              : typeof data.error === "string"
                ? data.error
                : "We couldn't restore that version.",
          upgradeUrl: typeof data.upgradeUrl === "string" ? data.upgradeUrl : undefined,
        });
      }
      setMessage({
        tone: "ok",
        text:
          entry.kind === "publication"
            ? `Rolled back live publication to ${entry.label}.`
            : `Restored ${entry.label} into your private draft. Publish in Website Studio when ready.`,
      });
      setMode("draft");
      setNonce((value) => value + 1);
      router.refresh();
    } catch {
      setMessage({ tone: "error", text: "Network error while restoring version. Please retry." });
    } finally {
      setRestoring(false);
    }
  }

  function handleRetry() {
    setFrameError(null);
    setNonce((value) => value + 1);
  }

  return (
    <div className="space-y-4 pb-24" data-openpage-preview-client="true">
      {!entitled ? (
        <section
          role="status"
          data-preview-unpaid-banner="true"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-[color:var(--ws-text)]">
              Private Free Preview — Not Published Yet
            </p>
            <p className="text-xs text-[color:var(--ws-muted)]">
              Only authorized team members signed in to your account can inspect this preview. When you are happy with your site, activate Website Studio (KES 999 / 30 days) to publish <span className="font-mono">/b/{slug}</span> live for customers.
            </p>
          </div>
          <Link href={resolvedUpgradeUrl} className="jata-btn jata-btn-primary text-xs shrink-0">
            Activate to Publish
          </Link>
        </section>
      ) : null}

      {draftValidationError ? (
        <section role="alert" className="rounded-2xl border border-red-500/40 bg-red-500/10 p-4 text-sm space-y-2">
          <p className="font-semibold text-red-700 dark:text-red-300">Saved draft needs repair before preview</p>
          <p className="text-xs text-[color:var(--ws-muted)]">{draftValidationError}</p>
          <div className="flex flex-wrap gap-2">
            <Link href={`/dashboard/businesses/${businessId}/studio`} className="jata-btn jata-btn-primary text-xs">
              Fix in Website Studio
            </Link>
            <button type="button" className="jata-btn jata-btn-secondary text-xs" onClick={handleRetry}>
              Retry preview
            </button>
          </div>
        </section>
      ) : null}

      {historyError ? (
        <section role="alert" className="rounded-2xl border border-red-500/40 bg-red-500/10 p-4 text-sm space-y-2">
          <p className="font-semibold text-red-700 dark:text-red-300">{historyError.text}</p>
          <div className="flex flex-wrap gap-2">
            {historyError.status === 401 ? (
              <Link href={`/login?next=${encodeURIComponent(`/dashboard/businesses/${businessId}/preview`)}`} className="jata-btn jata-btn-primary text-xs">
                Sign in again
              </Link>
            ) : (
              <button type="button" className="jata-btn jata-btn-secondary text-xs" onClick={handleRetry}>
                Retry
              </button>
            )}
          </div>
        </section>
      ) : null}

      <div className="jata-toolbar">
        <div className="flex min-w-0 flex-wrap gap-2" role="group" aria-label="Preview mode">
          <button
            type="button"
            className={`jata-btn ${effectiveMode === "draft" ? "jata-btn-primary" : "jata-btn-secondary"}`}
            aria-pressed={effectiveMode === "draft"}
            onClick={() => { setMode("draft"); setNonce((value) => value + 1); }}
          >
            Draft preview
          </button>
          <button
            type="button"
            disabled={!canViewLive}
            className={`jata-btn ${effectiveMode === "live" ? "jata-btn-primary" : "jata-btn-secondary"} disabled:opacity-50`}
            aria-pressed={effectiveMode === "live"}
            title={canViewLive ? "Inspect the currently published live website" : "Publish your draft first to inspect the live website"}
            onClick={() => { setMode("live"); setNonce((value) => value + 1); }}
          >
            Live site {canViewLive ? `(v${publishedVersion})` : "(not published)"}
          </button>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2" role="group" aria-label="Device">
          {DEVICES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`jata-btn ${device === entry.id ? "jata-btn-primary" : "jata-btn-secondary"}`}
              aria-pressed={device === entry.id}
              onClick={() => setDevice(entry.id)}
            >
              {entry.label}
            </button>
          ))}
          <button type="button" className="jata-btn jata-btn-ghost" onClick={handleRetry}>Reload</button>
          <a className="jata-btn jata-btn-ghost whitespace-nowrap" href={src} target="_blank" rel="noopener noreferrer">
            Open in new tab
          </a>
        </div>
      </div>

      <p className="text-sm text-zinc-600">
        {effectiveMode === "draft"
          ? `Showing your private draft (version ${draftVersion}). Only authorized team members can see this.`
          : `Showing the live published website (version ${publishedVersion}) — what customers see right now.`}
      </p>

      <div className="flex justify-center">
        <div
          className="relative w-full min-w-0 overflow-hidden rounded-2xl border bg-zinc-100"
          style={{ width: "100%", maxWidth: active.width }}
        >
          {!frameLoaded && !frameError ? (
            <div className="absolute inset-x-0 top-0 z-10 bg-zinc-900/80 px-3 py-1.5 text-center text-xs text-zinc-100">
              Loading {effectiveMode === "draft" ? "private draft preview" : "live site"}…
            </div>
          ) : null}
          {frameError ? (
            <div className="flex flex-col items-center justify-center gap-3 p-8 text-center" style={{ minHeight: 360 }}>
              <p className="text-sm font-semibold text-red-700">{frameError}</p>
              <button type="button" className="jata-btn jata-btn-primary text-xs" onClick={handleRetry}>
                Retry Preview
              </button>
            </div>
          ) : (
            <iframe
              key={`${effectiveMode}-${device}-${nonce}`}
              src={src}
              title={effectiveMode === "draft" ? "Draft preview" : "Live site preview"}
              className="jata-preview-frame w-full"
              style={{ height: active.height, border: 0 }}
              onLoad={() => setFrameLoaded(true)}
              onError={() => setFrameError("The preview frame could not load. Please retry or open in a new tab.")}
            />
          )}
        </div>
      </div>

      <section className="jata-card">
        <h2 className="text-sm font-bold">Version history &amp; rollback</h2>
        {historyLoading ? (
          <p className="mt-2 text-sm text-zinc-600">Loading saved snapshots…</p>
        ) : versions.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">Saved draft revisions and published versions appear here so you can roll back anytime.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {versions.map((entry) => {
              const requiresPlan = entry.kind === "publication" && !entitled;
              return (
                <li key={`${entry.kind}-${entry.version}`} className="jata-section-row">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-semibold">{entry.label}</p>
                    <p className="text-xs text-zinc-600">
                      {entry.publishedAt ? formatDateTime(entry.publishedAt) : "Saved snapshot"}
                    </p>
                  </div>
                  {requiresPlan ? (
                    <Link href={resolvedUpgradeUrl} className="jata-btn jata-btn-secondary text-xs">
                      Activate to roll back live
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="jata-btn jata-btn-secondary"
                      disabled={restoring}
                      onClick={() => void restore(entry)}
                    >
                      {restoring
                        ? "Restoring…"
                        : entry.kind === "publication"
                          ? "Roll back live"
                          : "Restore to draft"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {message ? (
          <div className="mt-3 flex flex-wrap items-center gap-2" role="status">
            <p className={`text-sm ${message.tone === "error" ? "jata-error" : "text-emerald-700"}`}>{message.text}</p>
            {message.upgradeUrl ? (
              <Link href={message.upgradeUrl} className="jata-btn jata-btn-primary text-xs">
                Activate Website Studio
              </Link>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
