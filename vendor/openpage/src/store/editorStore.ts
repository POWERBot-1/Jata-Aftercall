import { create } from 'zustand'

export type Viewport = 'desktop' | 'tablet' | 'mobile'
export type LeftSidebarTab = 'agent' | 'layers' | 'components'
export type RightSidebarTab = 'properties' | 'design' | 'media' | 'seo' | 'payments'
export type MobilePanel = null | LeftSidebarTab | RightSidebarTab

interface EditorState {
  selectedBlockId: string | null
  viewport: Viewport
  jsonDrawerOpen: boolean
  historyOpen: boolean
  shortcutsModalOpen: boolean
  previewMode: boolean
  activeProjectId: string | null
  leftTab: LeftSidebarTab
  rightTab: RightSidebarTab
  mobilePanel: MobilePanel
  // Generation state
  isGenerating: boolean
  generationPrompt: string | null
  generationError: string | null
  lastBuildSummary: {
    interpretedGoal?: string
    interpretedStyle?: string
    pagesCreated?: string[]
    usedUploadedPhotosCount?: number
    usedCatalogueItemsCount?: number
    paymentMethodsIncluded?: string[]
    missingFacts?: string[]
    guardrails?: string[]
    directionNote?: string | null
    providerLabel?: string
  } | null
  selectBlock: (id: string | null) => void
  setViewport: (vp: Viewport) => void
  setLeftTab: (tab: LeftSidebarTab) => void
  setRightTab: (tab: RightSidebarTab) => void
  setMobilePanel: (panel: MobilePanel) => void
  toggleJsonDrawer: () => void
  toggleHistory: () => void
  toggleShortcutsModal: () => void
  togglePreview: () => void
  setActiveProject: (id: string | null) => void
  setGenerating: (prompt: string | null) => void
  setGenerationError: (err: string | null) => void
  setLastBuildSummary: (summary: EditorState['lastBuildSummary']) => void
  clearGeneration: () => void
}

export const useEditorStore = create<EditorState>()((set) => ({
  selectedBlockId: null,
  viewport: 'desktop',
  jsonDrawerOpen: false,
  historyOpen: false,
  shortcutsModalOpen: false,
  previewMode: false,
  activeProjectId: null,
  leftTab: 'agent',
  rightTab: 'properties',
  mobilePanel: null,
  isGenerating: false,
  generationPrompt: null,
  generationError: null,
  lastBuildSummary: null,
  selectBlock: (id) => set({ selectedBlockId: id }),
  setViewport: (vp) => set({ viewport: vp }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setRightTab: (rightTab) => set({ rightTab }),
  setMobilePanel: (mobilePanel) => set({ mobilePanel }),
  toggleJsonDrawer: () => set((s) => ({ jsonDrawerOpen: !s.jsonDrawerOpen })),
  toggleHistory: () => set((s) => ({ historyOpen: !s.historyOpen })),
  toggleShortcutsModal: () => set((s) => ({ shortcutsModalOpen: !s.shortcutsModalOpen })),
  togglePreview: () => set((s) => ({ previewMode: !s.previewMode, ...(!s.previewMode ? { selectedBlockId: null, mobilePanel: null } : {}) })),
  setActiveProject: (id) => set({ activeProjectId: id }),
  setGenerating: (prompt) => set({ isGenerating: !!prompt, generationPrompt: prompt, generationError: null }),
  setGenerationError: (err) => set({ generationError: err }),
  setLastBuildSummary: (lastBuildSummary) => set({ lastBuildSummary }),
  clearGeneration: () => set({ isGenerating: false, generationPrompt: null }),
}))
