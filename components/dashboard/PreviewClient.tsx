"use client";

/**
 * Private Draft vs Live Website Preview.
 *
 * When `websiteId` is provided (OpenPage Website Studio), revision history and rollback
 * use `/api/studio/openpage/document` and `/api/studio/openpage/rollback`. Legacy callers
 * without `websiteId` preserve compatibility with `/api/experience/versions`.
 */

import { useEffect, useState } from "react";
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
  websiteId,
  slug,
  draftVersion,
  publishedVersion,
}: {
  businessId: string;
  websiteId?: string;
  slug: string;
  draftVersion: number;
  publishedVersion: number;
}) {
  const router = useRouter();
  const [device, setDevice] = useState<Device>("mobile");
  const [mode, setMode] = useState<"draft" | "live">("draft");
  const [nonce, setNonce] = useState(0);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [restoring, setRestoring] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const active = DEVICES.find((entry) => entry.id === device) || DEVICES[0];
  const canViewLive = publishedVersion > 0;
  const effectiveMode = mode === "live" && !canViewLive ? "draft" : mode;
  const src = effectiveMode === "draft" ? `/b/${slug}?preview=draft&v=${nonce}` : `/b/${slug}?v=${nonce}`;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        if (websiteId) {
          const response = await fetch(`/api/studio/openpage/document?websiteId=${encodeURIComponent(websiteId)}`, { cache: "no-store" });
          const data = await response.json().catch(() => ({}));
          if (cancelled) return;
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
            ? doc.revisions.slice(0, 10).map((r: { draftVersion: number; createdAt?: string | null; source?: string }) => ({
                version: r.draftVersion,
                kind: "revision" as const,
                publishedAt: r.createdAt ?? null,
                label: `Draft revision v${r.draftVersion}${r.source ? ` (${r.source.toLowerCase()})` : ""}`,
              }))
            : [];
          setVersions(pubs.length > 0 ? [...pubs, ...revs] : revs);
          return;
        }
        const response = await fetch(`/api/experience/versions?businessId=${encodeURIComponent(businessId)}`, { cache: "no-store" });
        const data = await response.json().catch(() => ({}));
        if (!cancelled) {
          setVersions(
            Array.isArray(data.versions)
              ? data.versions.map((v: { version: number; publishedAt: string | null }) => ({
                  version: v.version,
                  kind: "publication" as const,
                  publishedAt: v.publishedAt,
                  label: `Version ${v.version}`,
                }))
              : [],
          );
        }
      } catch {
        if (!cancelled) setVersions([]);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [businessId, websiteId, nonce]);

  async function restore(entry: VersionRow) {
    setRestoring(true);
    setMessage(null);
    try {
      if (websiteId) {
        const response = await fetch("/api/studio/openpage/rollback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            websiteId,
            expectedDraftVersion: draftVersion,
            ...(entry.kind === "publication"
              ? { targetPublishedVersion: entry.version }
              : { targetDraftVersion: entry.version }),
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) return setMessage({ tone: "error", text: data.error || "We couldn’t restore that version." });
        setMessage({ tone: "ok", text: `Restored ${entry.label} to your private draft. Publish in Website Studio to make it live.` });
        setMode("draft");
        setNonce((value) => value + 1);
        router.refresh();
        return;
      }

      const response = await fetch("/api/experience/versions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessId, version: entry.version, expectedDraftVersion: draftVersion }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return setMessage({ tone: "error", text: data.error || "We couldn’t restore that version." });
      setMessage({ tone: "ok", text: `Version ${entry.version} restored to your draft. Publish it to make it live.` });
      setMode("draft");
      setNonce((value) => value + 1);
      router.refresh();
    } catch {
      setMessage({ tone: "error", text: "We couldn’t reach the server. Please try again." });
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="space-y-4 pb-24">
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
          <button type="button" className="jata-btn jata-btn-ghost" onClick={() => setNonce((value) => value + 1)}>Reload</button>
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
          className="w-full min-w-0 overflow-hidden rounded-2xl border bg-zinc-100"
          style={{ width: "100%", maxWidth: active.width }}
        >
          <iframe
            key={`${effectiveMode}-${device}-${nonce}`}
            src={src}
            title={effectiveMode === "draft" ? "Draft preview" : "Live site preview"}
            className="jata-preview-frame"
            style={{ height: active.height, border: 0 }}
          />
        </div>
      </div>

      <section className="jata-card">
        <h2 className="text-sm font-bold">Version history &amp; rollback</h2>
        {versions.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">Saved draft revisions and published versions appear here so you can roll back anytime.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {versions.map((entry) => (
              <li key={`${entry.kind}-${entry.version}`} className="jata-section-row">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">{entry.label}</p>
                  <p className="text-xs text-zinc-600">
                    {entry.publishedAt ? formatDateTime(entry.publishedAt) : "Saved snapshot"}
                  </p>
                </div>
                <button
                  type="button"
                  className="jata-btn jata-btn-secondary"
                  disabled={restoring}
                  onClick={() => void restore(entry)}
                >
                  {restoring ? "Restoring…" : "Restore to draft"}
                </button>
              </li>
            ))}
          </ul>
        )}
        {message ? (
          <p className={`mt-3 text-sm ${message.tone === "error" ? "jata-error" : "text-emerald-700"}`} role="status">{message.text}</p>
        ) : null}
      </section>
    </div>
  );
}
