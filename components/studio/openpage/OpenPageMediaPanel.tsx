"use client";

/* eslint-disable @next/next/no-img-element */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ImagePlus, Link2, RefreshCw, Sparkles, Upload } from "lucide-react";
import { PhotoLab } from "@/components/dashboard/PhotoLab";
import { FILE_INPUT_ACCEPT } from "@/lib/media/imageFormat";
import { prepareUpload, uploadPreparedImage } from "@/lib/media/browserImage";
import { useConfigStore } from "@/vendor/openpage/src/store/configStore";
import { useEditorStore } from "@/vendor/openpage/src/store/editorStore";
import { useOpenPagePersistence } from "./OpenPagePersistenceContext";

type MediaAssetRow = {
  id: string;
  url: string;
  kind: string;
  alt: string | null;
  source?: string;
  label?: string | null;
};

type AiStatusResponse = {
  provider?: {
    image?: { key: string; label: string; photorealistic: boolean; configured: boolean };
    vendorConnected?: boolean;
    note?: string;
  };
  storage?: {
    durableConfigured: boolean;
    providerId: string | null;
    reason: string | null;
  };
  quota?: {
    remainingImages: number;
    summary: string;
  };
};

export function OpenPageMediaPanel() {
  const { businessId } = useOpenPagePersistence();
  const config = useConfigStore((s) => s.config);
  const activePageId = useConfigStore((s) => s.activePageId);
  const addBlock = useConfigStore((s) => s.addBlock);
  const updateBlockProps = useConfigStore((s) => s.updateBlockProps);
  const selectBlock = useEditorStore((s) => s.selectBlock);

  const [assets, setAssets] = useState<MediaAssetRow[]>([]);
  const [status, setStatus] = useState<AiStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadKind, setUploadKind] = useState<"IMAGE" | "HERO" | "LOGO">("IMAGE");
  const [labOpen, setLabOpen] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [altInput, setAltInput] = useState("");
  const [urlKind, setUrlKind] = useState<"IMAGE" | "HERO" | "LOGO">("IMAGE");
  const [savingUrl, setSavingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [mediaRes, statusRes] = await Promise.all([
        fetch(`/api/media?businessId=${encodeURIComponent(businessId)}&limit=60`, { cache: "no-store" }),
        fetch(`/api/studio/ai/status?businessId=${encodeURIComponent(businessId)}`, { cache: "no-store" }),
      ]);
      const mediaData = await mediaRes.json().catch(() => ({}));
      const statusData = await statusRes.json().catch(() => ({}));
      if (mediaRes.ok && Array.isArray(mediaData.assets)) setAssets(mediaData.assets);
      if (statusRes.ok) setStatus(statusData as AiStatusResponse);
    } finally {
      setLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeBlocks = (() => {
    const pages = config.pages;
    if (!pages || pages.length === 0) return config.blocks;
    return (pages.find((p) => p.id === activePageId) ?? pages[0]).blocks;
  })();

  function applyAsHero(url: string) {
    const hero = activeBlocks.find((b) => b.type === "hero");
    if (hero) {
      updateBlockProps(hero.id, { heroImage: url });
      selectBlock(hero.id);
      toast.success("Hero image updated on this page");
      return;
    }
    const id = `block-hero-${Date.now()}`;
    addBlock({
      id,
      type: "hero",
      variant: "split",
      props: {
        headline: config.name || "Your business",
        subheadline: "Edit this headline in the Properties panel.",
        primaryCta: "Contact Us",
        heroImage: url,
      },
    }, 1);
    selectBlock(id);
    toast.success("Added Hero block with your image");
  }

  function applyAsLogo(url: string) {
    const nav = activeBlocks.find((b) => b.type === "navbar");
    if (nav) {
      updateBlockProps(nav.id, { logoImage: url });
      selectBlock(nav.id);
      toast.success("Navbar logo updated");
      return;
    }
    toast.info("Add a Navbar block first to place your logo.");
  }

  function addToGallery(url: string, alt: string | null) {
    const gallery = activeBlocks.find((b) => b.type === "gallery");
    if (gallery) {
      const current = Array.isArray(gallery.props.images) ? (gallery.props.images as Array<Record<string, string>>) : [];
      updateBlockProps(gallery.id, { images: [...current, { src: url, alt: alt || config.name, caption: alt || "" }] });
      selectBlock(gallery.id);
      toast.success("Added image to Gallery block");
      return;
    }
    const id = `block-gallery-${Date.now()}`;
    addBlock({
      id,
      type: "gallery",
      variant: "grid",
      props: {
        title: `${config.name || "Business"} Gallery`,
        images: [{ src: url, alt: alt || config.name, caption: alt || "" }],
      },
    });
    selectBlock(id);
    toast.success("Created Gallery block with your image");
  }

  function insertImageBlock(url: string, alt: string | null) {
    const id = `block-image-${Date.now()}`;
    addBlock({
      id,
      type: "image",
      variant: "side-by-side",
      props: {
        src: url,
        alt: alt || config.name,
        title: alt || config.name,
        subtitle: "Edit image title and caption in Properties.",
        imageSide: "left",
      },
    });
    selectBlock(id);
    toast.success("Inserted Image block");
  }

  async function handleDeviceUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const prepared = await prepareUpload(file);
      if (prepared.status !== "ok") {
        setUploadError(prepared.issue.message);
        return;
      }
      const uploaded = await uploadPreparedImage({
        businessId,
        upload: prepared.upload,
        kind: uploadKind,
        alt: file.name.replace(/\.[^.]+$/, "").slice(0, 120) || config.name,
        source: "UPLOAD",
        label: "ACTUAL",
      });
      if (uploaded.status !== "ok") {
        setUploadError(uploaded.error);
        return;
      }
      toast.success("Photo uploaded to your business library");
      await loadAll();
    } catch {
      setUploadError("We could not upload that photo. Please try again.");
    } finally {
      setUploading(false);
    }
  }

  async function saveHostedUrl(event: React.FormEvent) {
    event.preventDefault();
    setUrlError(null);
    const trimmed = urlInput.trim();
    if (!/^https:\/\//i.test(trimmed)) {
      setUrlError("Enter a valid https:// image URL.");
      return;
    }
    setSavingUrl(true);
    try {
      const response = await fetch("/api/media", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessId,
          url: trimmed,
          kind: urlKind,
          alt: altInput.trim() || `${config.name} image`,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setUrlError(typeof data.error === "string" ? data.error : "Could not save that image URL.");
        return;
      }
      setUrlInput("");
      setAltInput("");
      toast.success("Image URL saved to your business media library");
      await loadAll();
    } catch {
      setUrlError("Could not reach the server. Please try again.");
    } finally {
      setSavingUrl(false);
    }
  }

  const durableConfigured = status?.storage?.durableConfigured ?? null;
  const providerLabel = status?.provider?.image?.label ?? "Checking…";
  const photorealistic = status?.provider?.image?.photorealistic ?? false;

  return (
    <div className="p-3.5 space-y-3.5 text-text-0">
      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-text-2">Images &amp; Media</h3>
        <p className="mt-1 text-[11px] text-text-2 leading-relaxed">
          Generate images with JATA or upload your own business, logo, product, team, and gallery pictures, then place them directly into any section.
        </p>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept={FILE_INPUT_ACCEPT}
        className="hidden"
        onChange={(e) => void handleDeviceUpload(e)}
      />

      {/* Two primary image workflows */}
      <div className="grid grid-cols-1 gap-2">
        <button
          type="button"
          onClick={() => setLabOpen(true)}
          className="w-full rounded-lg border border-green/40 bg-green/10 px-3 py-2.5 text-left transition-colors hover:bg-green/20"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-green">
            <Sparkles size={13} /> Generate images for me
          </div>
          <p className="mt-0.5 text-[10.5px] text-text-2">
            Provider: {providerLabel} ({photorealistic ? "photorealistic AI" : "JATA branded artwork"})
            {status?.quota?.summary ? ` · ${status.quota.summary}` : ""}
          </p>
        </button>

        <div className="rounded-lg border border-border-default bg-bg-2 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-text-0">
              <Upload size={13} /> Upload my own pictures
            </span>
            <select
              aria-label="Upload picture role"
              value={uploadKind}
              onChange={(e) => setUploadKind(e.target.value as "IMAGE" | "HERO" | "LOGO")}
              className="rounded-sm border border-border-default bg-bg-3 px-1.5 py-0.5 text-[10px] text-text-0 outline-hidden focus:border-green"
            >
              <option value="IMAGE">Gallery / Product</option>
              <option value="HERO">Hero / Cover</option>
              <option value="LOGO">Logo</option>
            </select>
          </div>
          <p className="text-[10.5px] text-text-2">
            Logos, hero photos, dishes, products, services, team &amp; gallery (JPEG, PNG, WebP · up to 8 MB).
          </p>
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className="w-full rounded-sm bg-bg-4 px-2.5 py-1.5 text-[11px] font-medium text-text-0 hover:bg-bg-5 disabled:opacity-50 transition-colors"
          >
            {uploading ? "Uploading photo…" : "Choose picture from device"}
          </button>
          {uploadError ? (
            <p className="text-[10.5px] text-status-red leading-snug" role="alert">
              {uploadError}
            </p>
          ) : null}
        </div>
      </div>

      {/* Honest provider / durable storage readiness banner */}
      {durableConfigured === false ? (
        <div className="rounded-lg border border-status-yellow/40 bg-status-yellow/10 p-2.5 text-[11px] text-text-1" role="status">
          <div className="flex items-start gap-1.5 font-semibold text-status-yellow">
            <AlertTriangle size={13} className="shrink-0 mt-0.5" />
            <span>Durable object storage not yet configured</span>
          </div>
          <p className="mt-1 text-[10.5px] leading-relaxed text-text-2">
            {status?.storage?.reason}
          </p>
        </div>
      ) : durableConfigured === true ? (
        <div className="flex items-center gap-1.5 rounded-lg border border-green/30 bg-green/10 px-2.5 py-2 text-[11px] text-green">
          <CheckCircle2 size={13} className="shrink-0" />
          <span>Durable media storage active ({status?.storage?.providerId}).</span>
        </div>
      ) : null}

      {/* Register hosted HTTPS image URL (always supported with tenant isolation & safe URL validation) */}
      <form onSubmit={saveHostedUrl} className="rounded-lg border border-border-default bg-bg-2 p-2.5 space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-text-1">
          <Link2 size={12} /> Add hosted HTTPS image URL
        </div>
        <input
          type="url"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder="https://example.com/photo.jpg"
          className="w-full rounded-sm border border-border-default bg-bg-3 px-2 py-1.5 text-[11px] text-text-0 outline-hidden focus:border-green"
        />
        <div className="flex gap-1.5">
          <input
            type="text"
            value={altInput}
            onChange={(e) => setAltInput(e.target.value)}
            placeholder="Description / alt text"
            className="flex-1 rounded-sm border border-border-default bg-bg-3 px-2 py-1 text-[11px] text-text-0 outline-hidden focus:border-green"
          />
          <select
            aria-label="Hosted image role"
            value={urlKind}
            onChange={(e) => setUrlKind(e.target.value as "IMAGE" | "HERO" | "LOGO")}
            className="rounded-sm border border-border-default bg-bg-3 px-1.5 py-1 text-[10.5px] text-text-0 outline-hidden focus:border-green"
          >
            <option value="IMAGE">Gallery</option>
            <option value="HERO">Hero</option>
            <option value="LOGO">Logo</option>
          </select>
        </div>
        {urlError ? <p className="text-[10.5px] text-status-red" role="alert">{urlError}</p> : null}
        <button
          type="submit"
          disabled={savingUrl || !urlInput.trim()}
          className="w-full rounded-sm bg-bg-4 px-2.5 py-1.5 text-[11px] font-medium text-text-0 hover:bg-bg-5 disabled:opacity-50 transition-colors"
        >
          {savingUrl ? "Saving…" : "Save image to business library"}
        </button>
      </form>

      {/* Tenant-scoped Media Library */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-text-3">
            Business Library ({assets.length})
          </span>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1 text-[10px] text-text-2 hover:text-text-0"
          >
            <RefreshCw size={10} /> Refresh
          </button>
        </div>

        {loading ? (
          <p className="text-[11px] text-text-3 py-4 text-center">Loading your business media…</p>
        ) : assets.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-default p-4 text-center">
            <ImagePlus size={16} className="mx-auto text-text-3 mb-1.5" />
            <p className="text-[11px] text-text-2">No images saved for this business yet.</p>
            <p className="text-[10px] text-text-3 mt-0.5">Upload your own photos, generate images, or save an HTTPS image URL above.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {assets.map((asset) => (
              <div key={asset.id} className="rounded-lg border border-border-default bg-bg-2 overflow-hidden">
                <img src={asset.url} alt={asset.alt || "Business media"} className="h-24 w-full object-cover bg-bg-3" />
                <div className="p-2 space-y-1.5">
                  <p className="truncate text-[11px] font-medium text-text-1">{asset.alt || asset.kind}</p>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => applyAsHero(asset.url)}
                      className="rounded-sm border border-border-default bg-bg-3 px-1.5 py-1 text-[10px] text-text-1 hover:border-green hover:text-text-0"
                    >
                      Use as Hero
                    </button>
                    <button
                      type="button"
                      onClick={() => addToGallery(asset.url, asset.alt)}
                      className="rounded-sm border border-border-default bg-bg-3 px-1.5 py-1 text-[10px] text-text-1 hover:border-green hover:text-text-0"
                    >
                      + Gallery
                    </button>
                    <button
                      type="button"
                      onClick={() => insertImageBlock(asset.url, asset.alt)}
                      className="rounded-sm border border-border-default bg-bg-3 px-1.5 py-1 text-[10px] text-text-1 hover:border-green hover:text-text-0"
                    >
                      + Image Block
                    </button>
                    <button
                      type="button"
                      onClick={() => applyAsLogo(asset.url)}
                      className="rounded-sm border border-border-default bg-bg-3 px-1.5 py-1 text-[10px] text-text-1 hover:border-green hover:text-text-0"
                    >
                      Set Logo
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {labOpen ? (
        <PhotoLab
          businessId={businessId}
          imageKind="HERO"
          subjectType="BUSINESS"
          subjectName={config.name || "Website image"}
          initialTab="create"
          onUse={(url, asset) => {
            setLabOpen(false);
            applyAsHero(url);
            if (asset) void loadAll();
          }}
          onClose={() => { setLabOpen(false); void loadAll(); }}
        />
      ) : null}
    </div>
  );
}
