"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

export type SaveNowResult = {
  ok: boolean;
  draftVersion: number;
  error?: string;
};

type OpenPagePersistenceValue = {
  websiteId: string;
  businessId: string;
  publicUrl: string;
  entitled: boolean;
  upgradeUrl: string;
  draftVersion: number;
  setDraftVersion: (version: number) => void;
  publishedVersion: number;
  setPublishedVersion: (version: number) => void;
  websiteStatus: string;
  setWebsiteStatus: (status: string) => void;
  isDirty: boolean;
  setIsDirty: (dirty: boolean) => void;
  isSaving: boolean;
  setIsSaving: (saving: boolean) => void;
  saveNow: () => Promise<SaveNowResult>;
  registerSaveNow: (fn: () => Promise<SaveNowResult>) => void;
  ready: boolean;
};

const OpenPagePersistenceContext = createContext<OpenPagePersistenceValue | null>(null);

export function OpenPagePersistenceProvider({
  websiteId,
  businessId,
  publicUrl,
  entitled,
  upgradeUrl,
  initialDraftVersion,
  initialPublishedVersion,
  initialWebsiteStatus,
  ready,
  children,
}: {
  websiteId: string;
  businessId: string;
  publicUrl: string;
  entitled: boolean;
  upgradeUrl: string;
  initialDraftVersion: number;
  initialPublishedVersion: number;
  initialWebsiteStatus: string;
  ready: boolean;
  children: ReactNode;
}) {
  const [draftVersion, setDraftVersion] = useState(initialDraftVersion);
  const [publishedVersion, setPublishedVersion] = useState(initialPublishedVersion);
  const [websiteStatus, setWebsiteStatus] = useState(initialWebsiteStatus);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const saveNowRef = useRef<() => Promise<SaveNowResult>>(async () => ({
    ok: true,
    draftVersion,
  }));

  const registerSaveNow = useCallback((fn: () => Promise<SaveNowResult>) => {
    saveNowRef.current = fn;
  }, []);

  const saveNow = useCallback(async () => {
    return saveNowRef.current();
  }, []);

  return (
    <OpenPagePersistenceContext.Provider
      value={{
        websiteId,
        businessId,
        publicUrl,
        entitled,
        upgradeUrl,
        draftVersion,
        setDraftVersion,
        publishedVersion,
        setPublishedVersion,
        websiteStatus,
        setWebsiteStatus,
        isDirty,
        setIsDirty,
        isSaving,
        setIsSaving,
        saveNow,
        registerSaveNow,
        ready,
      }}
    >
      {children}
    </OpenPagePersistenceContext.Provider>
  );
}

export function useOpenPagePersistence() {
  const value = useContext(OpenPagePersistenceContext);
  if (!value) throw new Error("OpenPage editor must be mounted inside its JATA persistence provider.");
  return value;
}
