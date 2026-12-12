import { useState, useRef, useEffect } from 'react'
import {
  Monitor,
  Tablet,
  Smartphone,
  Undo2,
  Redo2,
  Code,
  Clock,
  Eye,
  Plus,
  HelpCircle,
  Download,
  Loader2,
  ExternalLink,
  Sparkles,
  Image as ImageIcon,
  CreditCard,
} from 'lucide-react'
import { toast } from 'sonner'
import { useEditorStore, type Viewport } from '@openpage/store/editorStore'
import { useConfigStore } from '@openpage/store/configStore'
import { useProjectsStore } from '@openpage/store/projectsStore'
import type { PageConfig } from '@openpage/blocks/types'
import { exportToHTML, downloadHTML } from '@openpage/lib/export-html'
import { useOpenPagePersistence } from '@/components/studio/openpage/OpenPagePersistenceContext'

const viewports: { value: Viewport; icon: typeof Monitor; label: string }[] = [
  { value: 'desktop', icon: Monitor, label: 'Desktop' },
  { value: 'tablet', icon: Tablet, label: 'Tablet' },
  { value: 'mobile', icon: Smartphone, label: 'Mobile' },
]

function AddPagePopover({ onAdd, onClose }: { onAdd: (name: string, path: string) => void; onClose: () => void }) {
  const [name, setName] = useState('')
  const [path, setPath] = useState('/')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { inputRef.current?.focus() }, [])

  function submit() {
    const trimmed = name.trim()
    if (!trimmed) return
    const cleanPath = path.trim() || `/${trimmed.toLowerCase().replace(/\s+/g, '-')}`
    onAdd(trimmed, cleanPath)
    onClose()
  }

  return (
    <div className="absolute top-full left-0 mt-1 bg-bg-2 border border-border-default rounded-lg p-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.4)] z-20 w-52">
      <div className="space-y-2">
        <div>
          <label className="block text-[10px] text-text-3 mb-0.5">Page name</label>
          <input
            ref={inputRef}
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (!path || path === '/') setPath(`/${e.target.value.toLowerCase().replace(/\s+/g, '-')}`)
            }}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') onClose() }}
            placeholder="About"
            className="w-full px-2 py-1.5 rounded border border-border-default bg-bg-3 text-text-0 text-[11.5px] outline-none focus:border-green"
          />
        </div>
        <div>
          <label className="block text-[10px] text-text-3 mb-0.5">Path</label>
          <input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') onClose() }}
            placeholder="/about"
            className="w-full px-2 py-1.5 rounded border border-border-default bg-bg-3 text-text-0 text-[11.5px] outline-none focus:border-green font-mono"
          />
        </div>
        <button
          onClick={submit}
          disabled={!name.trim()}
          className="w-full py-1.5 rounded bg-green text-black text-[11px] font-semibold hover:bg-green-dim transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
        >
          Add Page
        </button>
      </div>
    </div>
  )
}

function PageTab({ page, isActive, onClick, onRename, onDelete, canDelete }: {
  page: PageConfig
  isActive: boolean
  onClick: () => void
  onRename: (name: string) => void
  onDelete: () => void
  canDelete: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(page.name)
  const [showContext, setShowContext] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (editing) inputRef.current?.focus() }, [editing])

  function commitRename() {
    const trimmed = name.trim()
    if (trimmed && trimmed !== page.name) onRename(trimmed)
    else setName(page.name)
    setEditing(false)
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commitRename}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commitRename()
          if (e.key === 'Escape') { setName(page.name); setEditing(false) }
        }}
        className="px-2 py-1 rounded text-xs bg-bg-3 border border-green outline-none w-20"
        onClick={(e) => e.stopPropagation()}
      />
    )
  }

  return (
    <div className="relative">
      <button
        onClick={onClick}
        onDoubleClick={(e) => { e.stopPropagation(); setEditing(true) }}
        onContextMenu={(e) => { e.preventDefault(); setShowContext(true) }}
        className={`px-2 py-1 rounded text-xs transition-all ${
          isActive ? 'bg-bg-3 text-text-0' : 'text-text-3 hover:text-text-1 hover:bg-bg-2'
        }`}
        title={`${page.name} (${page.path})`}
      >
        {page.name}
      </button>
      {showContext && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setShowContext(false)} />
          <div className="absolute top-full left-0 mt-1 bg-bg-2 border border-border-default rounded-lg p-1 shadow-[0_8px_24px_rgba(0,0,0,0.4)] z-20 min-w-[100px]">
            <button
              onClick={() => { setShowContext(false); setEditing(true) }}
              className="w-full text-left px-2.5 py-1.5 rounded text-[11px] text-text-1 hover:bg-bg-3 hover:text-text-0 transition-colors"
            >
              Rename
            </button>
            {canDelete && (
              <button
                onClick={() => { setShowContext(false); onDelete() }}
                className="w-full text-left px-2.5 py-1.5 rounded text-[11px] text-text-1 hover:bg-status-red/10 hover:text-status-red transition-colors"
              >
                Delete
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export function CanvasToolbar() {
  const {
    viewport, setViewport, toggleJsonDrawer, jsonDrawerOpen, toggleHistory,
    togglePreview, toggleShortcutsModal, previewMode, activeProjectId,
    setLeftTab, setRightTab, setMobilePanel,
  } = useEditorStore()
  const { undo, redo, canUndo, canRedo } = useConfigStore()
  const undoStack = useConfigStore((s) => s.undoStack)
  const redoStack = useConfigStore((s) => s.redoStack)
  const pages = useConfigStore((s) => s.config.pages) ?? []
  const activePageId = useConfigStore((s) => s.activePageId)
  const setActivePage = useConfigStore((s) => s.setActivePage)
  const addPage = useConfigStore((s) => s.addPage)
  const removePage = useConfigStore((s) => s.removePage)
  const renamePage = useConfigStore((s) => s.renamePage)
  const projects = useProjectsStore((s) => s.projects)
  const configName = useConfigStore((s) => s.config.name)
  const config = useConfigStore((s) => s.config)
  const [showAddPage, setShowAddPage] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [openingPreview, setOpeningPreview] = useState(false)
  const {
    websiteId, businessId, publicUrl, entitled, upgradeUrl,
    draftVersion, publishedVersion, websiteStatus, isDirty, isSaving,
    setPublishedVersion, setWebsiteStatus, saveNow,
  } = useOpenPagePersistence()
  const isPublished = websiteStatus === 'PUBLISHED'
  const hasUnpublishedChanges = isPublished && draftVersion > publishedVersion

  const activeProject = activeProjectId ? projects.find((p) => p.id === activeProjectId) : null
  const projectName = activeProject?.name || configName

  async function handleOpenDraftPreview(openInNewTab = false) {
    setOpeningPreview(true)
    try {
      const saved = await saveNow()
      if (!saved.ok) return
      const target = openInNewTab
        ? `${publicUrl}?preview=draft`
        : `/dashboard/businesses/${encodeURIComponent(businessId)}/preview`
      if (openInNewTab) {
        window.open(target, '_blank', 'noopener,noreferrer')
      } else {
        window.location.assign(target)
      }
    } finally {
      setOpeningPreview(false)
    }
  }

  async function handlePublish(requestedAction?: 'publish' | 'unpublish') {
    const action = requestedAction ?? (isPublished ? 'unpublish' : 'publish')
    if (action === 'publish' && !entitled) {
      toast.error('Activate Website Studio (KES 999 / 30 days) to publish your website live.', {
        action: {
          label: 'Activate plan',
          onClick: () => window.location.assign(upgradeUrl),
        },
      })
      return
    }
    let currentDraftVersion = draftVersion
    if (action === 'publish' && (isDirty || isSaving || draftVersion < 1)) {
      const saved = await saveNow()
      if (!saved.ok || saved.draftVersion < 1) {
        toast.error('Save your draft before publishing.')
        return
      }
      currentDraftVersion = saved.draftVersion
    }
    setPublishing(true)
    try {
      const response = await fetch('/api/studio/openpage/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          websiteId,
          expectedDraftVersion: currentDraftVersion,
          expectedPublishedVersion: publishedVersion,
          action,
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        if (response.status === 403 && typeof data.upgradeUrl === 'string') {
          toast.error(typeof data.error === 'string' ? data.error : 'Activate Website Studio to publish.', {
            action: {
              label: 'Activate plan',
              onClick: () => window.location.assign(data.upgradeUrl),
            },
          })
          return
        }
        toast.error(typeof data.error === 'string' ? data.error : 'The website publication could not be changed.')
        return
      }
      if (data.published) {
        setPublishedVersion(data.version)
        setWebsiteStatus('PUBLISHED')
        toast.success('Website published')
      } else {
        setWebsiteStatus('UNPUBLISHED')
        toast.success('Website unpublished')
      }
    } catch {
      toast.error('Network error. Publication state was not confirmed.')
    } finally {
      setPublishing(false)
    }
  }

  async function handleExport() {
    setExporting(true)
    try {
      const html = await exportToHTML(config, { settings: activeProject?.settings })
      const filename = `${(activeProject?.name || config.name || 'site').toLowerCase().replace(/\s+/g, '-')}.html`
      downloadHTML(html, filename)
      toast('HTML exported')
    } catch {
      toast.error('Export failed')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="h-10 bg-bg-1 border-b border-border-default flex items-center px-3 gap-1 overflow-x-auto">
      {/* Breadcrumb */}
      <div className="flex items-center gap-1.5 text-xs text-text-3 shrink-0">
        <span
          className="cursor-pointer hover:text-text-1 transition-colors"
          onClick={() => window.location.assign('/dashboard/studio')}
        >
          Projects
        </span>
        <span>/</span>
        <span className="text-text-0 font-medium max-w-[120px] truncate">{projectName}</span>
      </div>

      <div className="w-px h-5 bg-border-default mx-1.5 shrink-0" />

      {/* Page tabs */}
      <div className="flex items-center gap-0.5 relative overflow-x-auto">
        {pages.map((page) => (
          <PageTab
            key={page.id}
            page={page}
            isActive={activePageId === page.id}
            onClick={() => setActivePage(page.id)}
            onRename={(name) => renamePage(page.id, name)}
            onDelete={() => removePage(page.id)}
            canDelete={pages.length > 1}
          />
        ))}
        <div className="relative">
          <button
            onClick={() => setShowAddPage(!showAddPage)}
            className="w-6 h-6 rounded flex items-center justify-center text-text-3 hover:text-green hover:bg-bg-2 transition-all"
            title="Add page"
            aria-label="Add page"
          >
            <Plus size={12} />
          </button>
          {showAddPage && (
            <AddPagePopover
              onAdd={(name, path) => addPage(name, path)}
              onClose={() => setShowAddPage(false)}
            />
          )}
        </div>
      </div>

      {/* Right side */}
      <div className="ml-auto flex items-center gap-1 shrink-0">
        {/* Viewport toggle */}
        {viewports.map(({ value, icon: Icon, label }) => (
          <button
            key={value}
            title={label}
            aria-label={label}
            aria-pressed={viewport === value}
            onClick={() => setViewport(value)}
            className={`w-7 h-7 rounded flex items-center justify-center text-xs transition-all ${
              viewport === value
                ? 'bg-bg-3 text-text-0'
                : 'text-text-3 hover:text-text-1 hover:bg-bg-3'
            }`}
          >
            <Icon size={14} />
          </button>
        ))}

        <div className="w-px h-5 bg-border-default mx-1" />

        {/* Undo/Redo */}
        <button
          onClick={() => {
            const label = undoStack[undoStack.length - 1]?.label
            undo()
            if (label) toast(`Undo: ${label}`, { duration: 1500 })
          }}
          disabled={!canUndo()}
          className="w-7 h-7 rounded flex items-center justify-center text-text-3 hover:text-text-1 hover:bg-bg-3 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
          title="Undo"
          aria-label="Undo"
        >
          <Undo2 size={14} />
        </button>
        <button
          onClick={() => {
            const label = redoStack[redoStack.length - 1]?.label
            redo()
            if (label) toast(`Redo: ${label}`, { duration: 1500 })
          }}
          disabled={!canRedo()}
          className="w-7 h-7 rounded flex items-center justify-center text-text-3 hover:text-text-1 hover:bg-bg-3 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
          title="Redo"
          aria-label="Redo"
        >
          <Redo2 size={14} />
        </button>

        <div className="w-px h-5 bg-border-default mx-1" />

        {/* Quick Studio Actions: AI Build, Images, Payments */}
        <button
          type="button"
          onClick={() => { setLeftTab('agent'); setMobilePanel('agent') }}
          className="h-7 px-2 rounded flex items-center gap-1 text-[11px] font-medium text-green hover:bg-green/10 transition-all"
          title="Describe your ideal website and let JATA build or refine it"
        >
          <Sparkles size={12} />
          <span className="hidden sm:inline">AI Build</span>
        </button>
        <button
          type="button"
          onClick={() => { setRightTab('media'); setMobilePanel('media') }}
          className="h-7 px-2 rounded flex items-center gap-1 text-[11px] text-text-2 hover:text-text-0 hover:bg-bg-3 transition-all"
          title="Generate images or upload your own pictures"
        >
          <ImageIcon size={12} />
          <span className="hidden lg:inline">Images</span>
        </button>
        <button
          type="button"
          onClick={() => { setRightTab('payments'); setMobilePanel('payments') }}
          className="h-7 px-2 rounded flex items-center gap-1 text-[11px] text-text-2 hover:text-text-0 hover:bg-bg-3 transition-all"
          title="Configure customer M-Pesa, Bank & Paystack payments"
        >
          <CreditCard size={12} />
          <span className="hidden lg:inline">Payments</span>
        </button>

        <div className="w-px h-5 bg-border-default mx-1" />

        {/* Preview toggle */}
        <button
          onClick={togglePreview}
          className={`h-7 px-2 rounded flex items-center gap-1 text-[11px] transition-all ${
            previewMode ? 'bg-green-glow text-green' : 'text-text-3 hover:text-text-1 hover:bg-bg-3'
          }`}
          title="Preview (P)"
          aria-label="Toggle preview mode"
          aria-pressed={previewMode}
        >
          <Eye size={13} />
          <span>Preview</span>
        </button>

        {/* JSON drawer toggle */}
        <button
          onClick={toggleJsonDrawer}
          className={`h-7 px-2 rounded flex items-center gap-1 text-[11px] transition-all ${
            jsonDrawerOpen ? 'bg-green-glow text-green' : 'text-text-3 hover:text-text-1 hover:bg-bg-3'
          }`}
          title="JSON (J)"
          aria-label="Toggle JSON drawer"
          aria-pressed={jsonDrawerOpen}
        >
          <Code size={13} />
          <span>JSON</span>
        </button>

        {/* History */}
        <button
          onClick={toggleHistory}
          className="h-7 px-2 rounded flex items-center gap-1 text-[11px] text-text-3 hover:text-text-1 hover:bg-bg-3 transition-all"
          title="History (H)"
          aria-label="Toggle version history"
        >
          <Clock size={13} />
          <span>History</span>
        </button>

        {/* Shortcuts help */}
        <button
          onClick={toggleShortcutsModal}
          className="w-7 h-7 rounded flex items-center justify-center text-text-3 hover:text-text-1 hover:bg-bg-3 transition-all"
          title="Keyboard shortcuts (?)"
          aria-label="Show keyboard shortcuts"
        >
          <HelpCircle size={14} />
        </button>

        <div className="w-px h-5 bg-border-default mx-1" />

        <span
          className="hidden xl:inline-flex items-center px-2 text-[11px] text-text-3"
          data-openpage-save-state={isSaving ? 'saving' : isDirty ? 'dirty' : draftVersion > 0 ? 'saved' : 'new'}
        >
          {isSaving ? 'Saving…' : isDirty ? 'Unsaved' : draftVersion > 0 ? `Saved v${draftVersion}` : 'New draft'}
        </span>

        {publicUrl ? (
          <button
            type="button"
            disabled={openingPreview || isSaving}
            onClick={() => void handleOpenDraftPreview(true)}
            className="h-7 px-2 rounded flex items-center gap-1 text-[11px] text-text-2 hover:text-text-0 hover:bg-bg-3 transition-all disabled:opacity-50"
            title={`Save and preview draft privately at ${publicUrl}?preview=draft`}
          >
            {openingPreview ? <Loader2 size={12} className="animate-spin" /> : <ExternalLink size={12} />}
            <span>Draft URL</span>
          </button>
        ) : null}

        {publicUrl && isPublished && publishedVersion > 0 ? (
          <a
            href={publicUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="h-7 px-2 rounded flex items-center gap-1 text-[11px] text-green hover:bg-green/10 transition-all"
            title={`Open live published website at ${publicUrl}`}
          >
            <ExternalLink size={12} />
            <span>View live</span>
          </a>
        ) : null}

        {hasUnpublishedChanges ? (
          <button
            onClick={() => void handlePublish('publish')}
            disabled={publishing || isSaving}
            className="h-7 px-2.5 rounded-lg bg-green/20 border border-green/50 text-green text-[11.5px] font-semibold hover:bg-green-glow transition-all disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
            title={entitled ? `Publish saved draft v${draftVersion} to ${publicUrl}` : 'Activate Website Studio to publish live'}
          >
            <span>{entitled ? `Publish v${draftVersion}` : 'Activate to Publish'}</span>
          </button>
        ) : null}

        <button
          onClick={() => void handlePublish()}
          disabled={publishing || (!isPublished && entitled && isSaving)}
          className="h-7 px-3 rounded-lg border border-green/40 text-green text-[11.5px] font-semibold hover:bg-green-glow transition-all disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
          title={
            isPublished
              ? `Published version ${publishedVersion}. Click to unpublish.`
              : entitled
                ? 'Publish the latest saved draft'
                : 'Activate Website Studio (KES 999 / 30 days) to publish live'
          }
        >
          {publishing ? <Loader2 size={12} className="animate-spin" /> : null}
          <span>{publishing ? 'Working…' : isPublished ? 'Unpublish' : entitled ? 'Publish' : 'Activate to Publish'}</span>
        </button>
        <button
          onClick={handleExport}
          disabled={exporting}
          className="h-7 px-3 rounded-lg bg-green text-bg-0 text-[11.5px] font-semibold hover:bg-green/90 transition-all disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5"
        >
          {exporting ? (
            <>
              <Loader2 size={12} className="animate-spin" />
              <span>Exporting...</span>
            </>
          ) : (
            <>
              <Download size={12} />
              <span>Export</span>
            </>
          )}
        </button>
      </div>
    </div>
  )
}
