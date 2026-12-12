"use client";

/* eslint-disable @next/next/no-img-element */
import { useRef, useState } from "react";
import { Sparkles, Upload } from "lucide-react";
import { MediaPicker } from "@/components/dashboard/MediaPicker";
import { PhotoLab } from "@/components/dashboard/PhotoLab";
import { FILE_INPUT_ACCEPT } from "@/lib/media/imageFormat";
import { prepareUpload, uploadPreparedImage } from "@/lib/media/browserImage";
import { useOpenPagePersistence } from "./OpenPagePersistenceContext";

type Props = {
  label: string;
  value: string;
  onChange: (url: string) => void;
  kind?: "IMAGE" | "LOGO" | "HERO";
};

export function OpenPageMediaField({ label, value, onChange, kind = "IMAGE" }: Props) {
  const { businessId } = useOpenPagePersistence();
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [labOpen, setLabOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function handleFileSelect(event: React.ChangeEvent<HTMLInputElement>) {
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
        kind,
        alt: label,
        source: "UPLOAD",
        label: "ACTUAL",
      });
      if (uploaded.status !== "ok") {
        setUploadError(uploaded.error);
        return;
      }
      onChange(uploaded.asset.url);
    } catch {
      setUploadError("We could not upload that photo. Try again or enter a hosted https:// image URL.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="mb-2.5">
      <label className="mb-1 block text-[11.5px] font-medium text-text-2">{label}</label>
      {value ? (
        <div className="mb-1.5 overflow-hidden rounded-sm border border-border-default bg-bg-2">
          <img src={value} alt={label} className="h-20 w-full object-cover" />
        </div>
      ) : null}
      <div className="flex gap-1.5">
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="https://... or upload / generate below"
          className="flex-1 rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-xs text-text-0 outline-hidden focus:border-green"
        />
      </div>
      <input
        ref={fileRef}
        type="file"
        accept={FILE_INPUT_ACCEPT}
        className="hidden"
        onChange={(e) => void handleFileSelect(e)}
      />
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileRef.current?.click()}
          className="inline-flex items-center justify-center gap-1 rounded-sm border border-border-default bg-bg-2 px-2 py-1.5 text-[10.5px] font-medium text-text-1 transition-colors hover:border-border-hover hover:text-text-0 disabled:opacity-50"
        >
          <Upload size={11} /> {uploading ? "Uploading…" : "Upload my own"}
        </button>
        <button
          type="button"
          onClick={() => setLabOpen(true)}
          className="inline-flex items-center justify-center gap-1 rounded-sm border border-green/40 bg-green/10 px-2 py-1.5 text-[10.5px] font-medium text-green transition-colors hover:bg-green/20"
        >
          <Sparkles size={11} /> Generate for me
        </button>
      </div>
      <button
        type="button"
        onClick={() => setLibraryOpen((current) => !current)}
        className="mt-1 text-[10px] text-text-3 hover:text-text-1 underline"
      >
        {libraryOpen ? "Hide library picker" : "Choose from business media library"}
      </button>
      {uploadError ? (
        <p className="mt-1 text-[10.5px] text-status-red leading-snug" role="alert">
          {uploadError}
        </p>
      ) : null}
      {libraryOpen ? (
        <div className="mt-2 rounded-sm border border-border-default bg-white p-2 text-zinc-900">
          <MediaPicker
            businessId={businessId}
            label={label}
            value={value}
            kind={kind}
            subjectType={kind === "LOGO" ? "LOGO" : kind === "HERO" ? "BUSINESS" : "SECTION"}
            subjectName={label}
            onChange={(url) => { onChange(url); setLibraryOpen(false); }}
          />
        </div>
      ) : null}
      {labOpen ? (
        <PhotoLab
          businessId={businessId}
          imageKind={kind}
          subjectType={kind === "LOGO" ? "LOGO" : kind === "HERO" ? "BUSINESS" : "SECTION"}
          subjectName={label}
          initialTab="create"
          onUse={(url) => { onChange(url); setLabOpen(false); }}
          onClose={() => setLabOpen(false)}
        />
      ) : null}
    </div>
  );
}
