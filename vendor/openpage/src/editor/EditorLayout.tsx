import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  FolderOpen,
  Layers,
  Briefcase,
  UtensilsCrossed,
  Building2,
  BookOpen,
  Sparkles,
  PlusSquare,
  SlidersHorizontal,
  Palette,
  Image as ImageIcon,
  Globe,
  CreditCard,
  X,
} from 'lucide-react'
import { CanvasToolbar } from './CanvasToolbar'
import { LeftSidebar, ComponentsPanel } from './LeftSidebar'
import { LayersPanel } from './LayersPanel'
import { AgentPanel } from './AgentPanel'
import { Canvas } from './Canvas'
import { RightSidebar, RightSidebarContent } from './RightSidebar'
import { JsonDrawer } from './JsonDrawer'
import { VersionHistory } from './VersionHistory'
import { GenerationOverlay } from './GenerationOverlay'
import { useConfigStore } from '@openpage/store/configStore'
import { useEditorStore, type MobilePanel } from '@openpage/store/editorStore'
import { useProjectsStore } from '@openpage/store/projectsStore'
import { generateSiteConfig } from '@openpage/lib/generate-site'
import { templateMeta, buildTemplate } from '@openpage/lib/templates'
import { hexToRgb } from '@openpage/lib/theme-presets'
import { useOpenPagePersistence } from '@/components/studio/openpage/OpenPagePersistenceContext'

const templateIcons: Record<string, typeof Briefcase> = {
  Briefcase, UtensilsCrossed, Building2, BookOpen,
}

const MOBILE_TABS: Array<{ id: Exclude<MobilePanel, null>; label: string; icon: typeof Sparkles }> = [
  { id: 'agent', label: 'AI Build', icon: Sparkles },
  { id: 'layers', label: 'Pages', icon: Layers },
  { id: 'components', label: 'Blocks', icon: PlusSquare },
  { id: 'properties', label: 'Edit', icon: SlidersHorizontal },
  { id: 'design', label: 'Design', icon: Palette },
  { id: 'media', label: 'Media', icon: ImageIcon },
  { id: 'seo', label: 'SEO', icon: Globe },
  { id: 'payments', label: 'Payments', icon: CreditCard },
]

function useAutoSaveToProject() {
  const config = useConfigStore((s) => s.config)
  const activeProjectId = useEditorStore((s) => s.activeProjectId)
  const updateProjectConfig = useProjectsStore((s) => s.updateProjectConfig)
  const {
    websiteId, draftVersion, setDraftVersion, ready,
    setIsDirty, setIsSaving, registerSaveNow,
  } = useOpenPagePersistence()
  const loadedConfigRef = useRef<string | null>(null)
  const draftVersionRef = useRef(draftVersion)
  const inFlightSaveRef = useRef<Promise<{ ok: boolean; draftVersion: number; error?: string }> | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    draftVersionRef.current = draftVersion
  }, [draftVersion])

  useEffect(() => {
    loadedConfigRef.current = JSON.stringify(config)
    setIsDirty(false)
  }, [activeProjectId, websiteId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    registerSaveNow(async () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (inFlightSaveRef.current) {
        return inFlightSaveRef.current
      }
      const latestConfig = useConfigStore.getState().config
      const serialized = JSON.stringify(latestConfig)
      if (serialized === loadedConfigRef.current && draftVersionRef.current > 0) {
        return { ok: true, draftVersion: draftVersionRef.current }
      }
      const savePromise = (async () => {
        setIsSaving(true)
        try {
          const response = await fetch('/api/studio/openpage/document', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              websiteId,
              expectedDraftVersion: draftVersionRef.current,
              config: latestConfig,
            }),
          })
          const data = await response.json().catch(() => ({}))
          if (!response.ok) {
            const errorMsg =
              response.status === 401
                ? 'Your session expired. Sign in again to save and preview your draft.'
                : response.status === 409
                  ? 'This website changed in another session. Reload before continuing.'
                  : typeof data.error === 'string'
                    ? data.error
                    : 'Website Studio could not save this draft.'
            toast.error(errorMsg)
            return { ok: false, draftVersion: draftVersionRef.current, error: errorMsg }
          }
          loadedConfigRef.current = serialized
          draftVersionRef.current = data.draftVersion
          setDraftVersion(data.draftVersion)
          if (activeProjectId) updateProjectConfig(activeProjectId, latestConfig)
          setIsDirty(JSON.stringify(useConfigStore.getState().config) !== serialized)
          toast.success('Draft saved to JATA')
          return { ok: true, draftVersion: data.draftVersion as number }
        } catch {
          const errorMsg = 'Network error. Your latest changes are not yet saved.'
          toast.error(errorMsg)
          return { ok: false, draftVersion: draftVersionRef.current, error: errorMsg }
        } finally {
          setIsSaving(false)
          inFlightSaveRef.current = null
        }
      })()
      inFlightSaveRef.current = savePromise
      return savePromise
    })
  }, [registerSaveNow, websiteId, activeProjectId, setDraftVersion, setIsDirty, setIsSaving, updateProjectConfig])

  useEffect(() => {
    if (!ready || !activeProjectId || activeProjectId !== websiteId) return
    const serialized = JSON.stringify(config)
    if (serialized === loadedConfigRef.current) return

    setIsDirty(true)
    timerRef.current = window.setTimeout(async () => {
      timerRef.current = null
      if (inFlightSaveRef.current) return
      setIsSaving(true)
      const savePromise = (async () => {
        try {
          const response = await fetch('/api/studio/openpage/document', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ websiteId, expectedDraftVersion: draftVersionRef.current, config }),
          })
          const data = await response.json().catch(() => ({}))
          if (!response.ok) {
            if (response.status === 401) {
              toast.error('Your session expired. Sign in again to save and preview your draft.')
            } else if (response.status === 409) {
              toast.error('This website changed in another session. Reload before continuing.')
            } else {
              toast.error(typeof data.error === 'string' ? data.error : 'Website Studio could not save this draft.')
            }
            return { ok: false, draftVersion: draftVersionRef.current }
          }
          loadedConfigRef.current = serialized
          draftVersionRef.current = data.draftVersion
          setDraftVersion(data.draftVersion)
          updateProjectConfig(activeProjectId, config)
          setIsDirty(JSON.stringify(useConfigStore.getState().config) !== serialized)
          toast.success('Draft saved to JATA')
          return { ok: true, draftVersion: data.draftVersion as number }
        } catch {
          toast.error('Network error. Your latest changes are not yet saved.')
          return { ok: false, draftVersion: draftVersionRef.current }
        } finally {
          setIsSaving(false)
          inFlightSaveRef.current = null
        }
      })()
      inFlightSaveRef.current = savePromise
      await savePromise
    }, 700)

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [config, activeProjectId, websiteId, ready, draftVersion, setDraftVersion, setIsDirty, setIsSaving, updateProjectConfig])
}

function useGenerationOrchestration() {
  const isGenerating = useEditorStore((s) => s.isGenerating)
  const generationPrompt = useEditorStore((s) => s.generationPrompt)
  const clearGeneration = useEditorStore((s) => s.clearGeneration)
  const setGenerationError = useEditorStore((s) => s.setGenerationError)
  const setLastBuildSummary = useEditorStore((s) => s.setLastBuildSummary)
  const activeProjectId = useEditorStore((s) => s.activeProjectId)
  const setConfig = useConfigStore((s) => s.setConfig)
  const updateProjectConfig = useProjectsStore((s) => s.updateProjectConfig)
  const renameProject = useProjectsStore((s) => s.renameProject)
  const { websiteId } = useOpenPagePersistence()
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!isGenerating || !generationPrompt) return

    const controller = new AbortController()
    abortRef.current = controller

    const timeout = setTimeout(() => {
      controller.abort()
      setGenerationError('Generation timed out')
      toast.error('Generation timed out. Try again or start from a template.')
      clearGeneration()
    }, 30000)

    generateSiteConfig(generationPrompt, websiteId, controller.signal)
      .then(({ config, source, buildSummary, reply }) => {
        clearTimeout(timeout)
        if (controller.signal.aborted) return
        setConfig(config)
        setLastBuildSummary(buildSummary ?? null)
        if (activeProjectId) {
          updateProjectConfig(activeProjectId, config)
          if (config.name) renameProject(activeProjectId, config.name)
        }
        clearGeneration()
        if (reply) {
          toast.success(reply)
        } else if (source === 'template') {
          toast('Generated with JATA’s Website Studio engine. Review the draft before publishing.')
        }
      })
      .catch((err) => {
        clearTimeout(timeout)
        if (err instanceof Error && err.name === 'AbortError') return
        setGenerationError(err instanceof Error ? err.message : 'Generation failed')
        toast.error(err instanceof Error ? err.message : 'Generation failed')
        clearGeneration()
      })

    return () => {
      clearTimeout(timeout)
      controller.abort()
      abortRef.current = null
    }
  }, [isGenerating, generationPrompt, websiteId]) // eslint-disable-line react-hooks/exhaustive-deps
}

function EditorEmptyState() {
  const updateProjectConfig = useProjectsStore((s) => s.updateProjectConfig)
  const setConfig = useConfigStore((s) => s.setConfig)
  const setActiveProject = useEditorStore((s) => s.setActiveProject)
  const { websiteId } = useOpenPagePersistence()

  function startFromTemplate(tplId: string, tplName: string) {
    const next = buildTemplate(tplId, tplName)
    setActiveProject(websiteId)
    setConfig(next)
    updateProjectConfig(websiteId, next)
  }

  return (
    <div className="h-full flex items-center justify-center">
      <div className="flex flex-col items-center text-center px-6 max-w-md">
        <div className="w-12 h-12 rounded-xl bg-bg-3 border border-border-default flex items-center justify-center mb-4">
          <FolderOpen size={20} className="text-text-3" />
        </div>
        <h2 className="text-[16px] font-display font-semibold text-text-1 mb-1">No project selected</h2>
        <p className="text-text-2 text-[13px] mb-6">Open a project from Website Studio, or start from a template.</p>

        <button
          onClick={() => window.location.assign('/dashboard/studio')}
          className="px-5 py-2 rounded-xl bg-green text-black text-[13px] font-semibold hover:bg-green-dim active:scale-[0.97] transition-all mb-6"
        >
          Go to Website Studio
        </button>

        <div className="grid grid-cols-2 gap-2 w-full">
          {templateMeta.map((tpl) => {
            const rgb = hexToRgb(tpl.accent)
            const Icon = templateIcons[tpl.icon] || Layers
            return (
              <button
                key={tpl.id}
                onClick={() => startFromTemplate(tpl.id, tpl.name)}
                className="group relative bg-bg-1 border border-border-default rounded-lg p-3 text-left transition-all hover:border-border-hover card-lift hover:card-lift-hover active:scale-[0.97]"
              >
                <div
                  className="absolute inset-0 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none"
                  style={{ background: `rgba(${rgb}, 0.06)` }}
                />
                <div className="relative">
                  <div className="flex items-center gap-2 mb-1.5">
                    <div
                      className="w-6 h-6 rounded flex items-center justify-center shrink-0 transition-all opacity-70 group-hover:opacity-100 group-hover:scale-110"
                      style={{ background: `rgba(${rgb}, 0.12)`, color: tpl.accent }}
                    >
                      <Icon size={12} />
                    </div>
                    <div className="text-[11.5px] font-semibold text-text-0">{tpl.name}</div>
                  </div>
                  <div className="text-[10px] text-text-2 leading-snug mb-1.5">{tpl.description}</div>
                  <div className="text-[10px] text-text-3 flex items-center gap-1">
                    <Layers size={9} />
                    {tpl.blockCount} blocks
                  </div>
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function MobileEditorDrawer() {
  const mobilePanel = useEditorStore((s) => s.mobilePanel)
  const setMobilePanel = useEditorStore((s) => s.setMobilePanel)
  const [isMobileViewport, setIsMobileViewport] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(max-width: 767px)')
    const sync = () => setIsMobileViewport(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  if (!mobilePanel || !isMobileViewport) return null

  const activeLabel = MOBILE_TABS.find((t) => t.id === mobilePanel)?.label ?? 'Tools'

  return (
    <div className="md:hidden absolute inset-0 z-40 flex flex-col bg-bg-1" role="dialog" aria-label={`Mobile ${activeLabel} panel`}>
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-border-default shrink-0">
        <span className="text-xs font-semibold text-text-0">{activeLabel}</span>
        <button
          type="button"
          onClick={() => setMobilePanel(null)}
          aria-label="Close panel"
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-text-2 hover:bg-bg-3 hover:text-text-0"
        >
          <X size={14} /> Done
        </button>
      </div>
      <div className="flex-1 flex flex-col overflow-y-auto">
        {mobilePanel === 'agent' ? (
          <AgentPanel />
        ) : mobilePanel === 'layers' ? (
          <LayersPanel />
        ) : mobilePanel === 'components' ? (
          <ComponentsPanel onAdded={() => setMobilePanel('properties')} />
        ) : (
          <RightSidebarContent tab={mobilePanel} />
        )}
      </div>
    </div>
  )
}

export function EditorLayout() {
  useAutoSaveToProject()
  useGenerationOrchestration()
  const previewMode = useEditorStore((s) => s.previewMode)
  const activeProjectId = useEditorStore((s) => s.activeProjectId)
  const mobilePanel = useEditorStore((s) => s.mobilePanel)
  const setMobilePanel = useEditorStore((s) => s.setMobilePanel)

  if (!activeProjectId) {
    return <EditorEmptyState />
  }

  return (
    <div className="h-full flex flex-col relative">
      <div className="flex-1 flex overflow-hidden relative">
        {!previewMode && <LeftSidebar />}
        <div className="flex-1 flex flex-col min-w-0 relative">
          <CanvasToolbar />
          <div className="flex-1 flex flex-col overflow-hidden relative">
            <Canvas />
            <JsonDrawer />
            <GenerationOverlay />
            {!previewMode && <MobileEditorDrawer />}
          </div>
          {/* Mobile responsive studio control bar */}
          {!previewMode && (
            <nav
              aria-label="Mobile editor tools"
              className="md:hidden flex items-center gap-1 overflow-x-auto border-t border-border-default bg-bg-1 px-2 py-1.5 shrink-0"
            >
              {MOBILE_TABS.map(({ id, label, icon: Icon }) => {
                const active = mobilePanel === id
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setMobilePanel(active ? null : id)}
                    aria-pressed={active}
                    className={`shrink-0 inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-green text-black font-semibold'
                        : 'bg-bg-2 text-text-1 hover:text-text-0'
                    }`}
                  >
                    <Icon size={12} />
                    <span>{label}</span>
                  </button>
                )
              })}
            </nav>
          )}
        </div>
        {!previewMode && <RightSidebar />}
      </div>
      <VersionHistory />
    </div>
  )
}
