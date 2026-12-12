import { useEffect } from 'react'
import { MousePointer2 } from 'lucide-react'
import { useEditorStore, type RightSidebarTab } from '@openpage/store/editorStore'
import { useConfigStore } from '@openpage/store/configStore'
import { PropertiesPanel } from './PropertiesPanel'
import { DesignPanel } from './DesignPanel'
import { OpenPageMediaPanel } from '@/components/studio/openpage/OpenPageMediaPanel'
import { OpenPageSeoPanel } from '@/components/studio/openpage/OpenPageSeoPanel'
import { OpenPagePaymentsPanel } from '@/components/studio/openpage/OpenPagePaymentsPanel'

const RIGHT_TABS: Array<{ id: RightSidebarTab; label: string }> = [
  { id: 'properties', label: 'Edit' },
  { id: 'design', label: 'Design' },
  { id: 'media', label: 'Media' },
  { id: 'seo', label: 'SEO' },
  { id: 'payments', label: 'Payments' },
]

export function RightSidebarContent({ tab }: { tab: RightSidebarTab }) {
  const selectedBlockId = useEditorStore((s) => s.selectedBlockId)
  const blocks = useConfigStore((s) => {
    const pages = s.config.pages
    if (!pages || pages.length === 0) return s.config.blocks
    const page = pages.find((p) => p.id === s.activePageId) ?? pages[0]
    return page.blocks
  })
  const selectedBlock = blocks.find((b) => b.id === selectedBlockId)

  if (tab === 'design') return <DesignPanel />
  if (tab === 'media') return <OpenPageMediaPanel />
  if (tab === 'seo') return <OpenPageSeoPanel />
  if (tab === 'payments') return <OpenPagePaymentsPanel />

  if (selectedBlock) {
    return (
      <>
        <PropertiesPanel block={selectedBlock} />
        <div className="mt-auto px-3.5 py-2.5 font-mono text-[10.5px] text-text-3 break-all border-t border-border-subtle">
          config.blocks[{blocks.indexOf(selectedBlock)}]
        </div>
      </>
    )
  }

  return (
    <div className="flex flex-col items-center justify-center text-center px-6 py-16 gap-3">
      <div className="w-10 h-10 rounded-lg bg-bg-3 border border-border-default flex items-center justify-center">
        <MousePointer2 size={16} className="text-text-3" />
      </div>
      <div>
        <p className="text-text-1 text-[12px] font-medium">Click a block to edit</p>
        <p className="text-text-3 text-[11px] mt-1">
          Select any section on the canvas to edit its text, images, buttons, or style — or switch to Design, Media, SEO, or Payments above.
        </p>
      </div>
    </div>
  )
}

export function RightSidebar() {
  const selectedBlockId = useEditorStore((s) => s.selectedBlockId)
  const tab = useEditorStore((s) => s.rightTab)
  const setTab = useEditorStore((s) => s.setRightTab)

  // Auto-switch to Edit Properties when a block is selected
  useEffect(() => {
    if (selectedBlockId) setTab('properties')
  }, [selectedBlockId, setTab])

  return (
    <div className="hidden md:flex w-[300px] bg-bg-1 border-l border-border-default flex-col shrink-0">
      {/* Tabs */}
      <div className="flex border-b border-border-default shrink-0 overflow-x-auto">
        {RIGHT_TABS.map((item) => (
          <button
            key={item.id}
            onClick={() => setTab(item.id)}
            className={`flex-1 min-w-0 px-1.5 py-2 text-[10.5px] font-medium transition-colors whitespace-nowrap ${
              tab === item.id
                ? 'text-text-0 border-b border-green'
                : 'text-text-3 hover:text-text-1'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        <RightSidebarContent tab={tab} />
      </div>
    </div>
  )
}
