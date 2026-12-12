import { useState } from 'react'
import { toast } from 'sonner'
import { Search, Layout, Type, Grid3X3, DollarSign, Megaphone, PanelBottom, MessageSquare, BarChart3, HelpCircle, Users, Mail, Newspaper, Image, Plus, Minus, Flag, FileText, ImageIcon, Play, GalleryHorizontalEnd, Sparkles } from 'lucide-react'
import { LayersPanel } from './LayersPanel'
import { AgentPanel } from './AgentPanel'
import { useConfigStore } from '@openpage/store/configStore'
import { useEditorStore, type LeftSidebarTab } from '@openpage/store/editorStore'
import { blockMetadata } from '@openpage/lib/block-metadata'
import { templateMeta, buildTemplate } from '@openpage/lib/templates'
import type { BlockType, BlockConfig } from '@openpage/blocks/types'

const blockIcons: Record<BlockType, typeof Layout> = {
  navbar: Layout, hero: Type, features: Grid3X3, pricing: DollarSign,
  cta: Megaphone, footer: PanelBottom, testimonials: MessageSquare,
  stats: BarChart3, faq: HelpCircle, team: Users, contact: Mail,
  newsletter: Newspaper, logocloud: Image, divider: Minus, banner: Flag,
  content: FileText, image: ImageIcon, video: Play, gallery: GalleryHorizontalEnd,
}

export function ComponentsPanel({ onAdded }: { onAdded?: () => void } = {}) {
  const [search, setSearch] = useState('')
  const [subTab, setSubTab] = useState<'blocks' | 'templates'>('blocks')
  const addBlock = useConfigStore((s) => s.addBlock)
  const setConfig = useConfigStore((s) => s.setConfig)
  const currentName = useConfigStore((s) => s.config.name)
  const selectBlock = useEditorStore((s) => s.selectBlock)

  const filtered = blockMetadata.filter((b) =>
    b.label.toLowerCase().includes(search.toLowerCase()) ||
    b.category.toLowerCase().includes(search.toLowerCase())
  )

  const filteredTemplates = templateMeta.filter((tpl) =>
    tpl.name.toLowerCase().includes(search.toLowerCase()) ||
    tpl.description.toLowerCase().includes(search.toLowerCase())
  )

  const grouped = filtered.reduce<Record<string, typeof blockMetadata>>((acc, b) => {
    if (!acc[b.category]) acc[b.category] = []
    acc[b.category].push(b)
    return acc
  }, {})

  function handleAdd(type: BlockType) {
    const meta = blockMetadata.find((b) => b.type === type)
    if (!meta) return
    const block: BlockConfig = {
      id: `block-${Date.now()}`,
      type,
      variant: meta.variants[0],
      props: { ...meta.defaultProps },
    }
    addBlock(block)
    selectBlock(block.id)
    toast(`${meta.label} added`)
    onAdded?.()
  }

  function handleApplyTemplate(templateId: string) {
    const tpl = templateMeta.find((item) => item.id === templateId)
    if (!tpl) return
    const preservedName = currentName && currentName.trim() ? currentName.trim() : tpl.name
    const built = buildTemplate(tpl.id, preservedName)
    setConfig(built)
    selectBlock(null)
    toast.success(`Applied ${tpl.name} starter template for ${preservedName}.`)
    onAdded?.()
  }

  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      <div className="px-3 pt-2.5 pb-1.5 space-y-2">
        <div className="grid grid-cols-2 gap-1 rounded-md bg-bg-2 p-0.5 border border-border-default">
          <button
            type="button"
            onClick={() => setSubTab('blocks')}
            className={`py-1 text-[11px] font-medium rounded-sm transition-colors ${
              subTab === 'blocks' ? 'bg-bg-3 text-text-0' : 'text-text-3 hover:text-text-1'
            }`}
          >
            Blocks ({blockMetadata.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('templates')}
            className={`py-1 text-[11px] font-medium rounded-sm transition-colors ${
              subTab === 'templates' ? 'bg-bg-3 text-text-0' : 'text-text-3 hover:text-text-1'
            }`}
          >
            Templates ({templateMeta.length})
          </button>
        </div>
        <div className="relative">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-3" />
          <input
            type="text"
            placeholder={subTab === 'templates' ? 'Search starter templates...' : 'Search blocks...'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pr-2 py-1.5 rounded-md border border-border-default bg-bg-2 text-text-0 text-[11px] outline-hidden focus:border-green placeholder:text-text-3"
            style={{ paddingLeft: '1.625rem' }}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {subTab === 'templates' ? (
          <div className="space-y-2 px-1 pt-1">
            {filteredTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-lg border border-border-default bg-bg-2 p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-text-0">{tpl.name}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-bg-3 text-text-2">{tpl.blockCount} blocks</span>
                </div>
                <p className="text-[11px] text-text-3 leading-relaxed">{tpl.description}</p>
                <button
                  type="button"
                  onClick={() => handleApplyTemplate(tpl.id)}
                  className="w-full mt-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md border border-border-default bg-bg-3 text-[11px] font-medium text-text-0 hover:border-green transition-colors"
                >
                  <Sparkles size={11} className="text-green" />
                  Apply Template
                </button>
              </div>
            ))}
            {filteredTemplates.length === 0 && (
              <div className="px-2 py-6 text-center text-[11px] text-text-3">
                No templates match "{search}"
              </div>
            )}
          </div>
        ) : (
          <>
            {Object.entries(grouped).map(([category, items]) => (
              <div key={category}>
                <div className="text-[9px] font-semibold uppercase tracking-wider text-text-3 px-1.5 pt-2.5 pb-1">
                  {category}
                </div>
                {items.map((meta) => {
                  const Icon = blockIcons[meta.type] || Layout
                  return (
                    <button
                      key={meta.type}
                      onClick={() => handleAdd(meta.type)}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[12px] text-text-1 hover:bg-bg-3 hover:text-text-0 transition-colors text-left group"
                    >
                      <div className="w-[22px] h-[22px] rounded-sm border border-border-default bg-bg-3 flex items-center justify-center text-[10px] shrink-0">
                        <Icon size={12} />
                      </div>
                      <span className="flex-1">{meta.label}</span>
                      <Plus size={11} className="text-text-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                    </button>
                  )
                })}
              </div>
            ))}
            {filtered.length === 0 && (
              <div className="px-2 py-6 text-center text-[11px] text-text-3">
                No blocks match "{search}"
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const LEFT_TABS: Array<{ id: LeftSidebarTab; label: string }> = [
  { id: 'agent', label: 'AI Build' },
  { id: 'layers', label: 'Layers' },
  { id: 'components', label: 'Blocks' },
]

export function LeftSidebar() {
  const tab = useEditorStore((s) => s.leftTab)
  const setTab = useEditorStore((s) => s.setLeftTab)

  return (
    <div className="hidden md:flex w-[280px] bg-bg-1 border-r border-border-default flex-col shrink-0">
      <div className="flex border-b border-border-default shrink-0">
        {LEFT_TABS.map((item) => (
          <button
            key={item.id}
            onClick={() => setTab(item.id)}
            className={`flex-1 py-2 text-[11px] font-medium transition-colors ${
              tab === item.id
                ? 'text-text-0 border-b border-green'
                : 'text-text-3 hover:text-text-1'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === 'layers' ? <LayersPanel /> : tab === 'components' ? <ComponentsPanel /> : <AgentPanel />}
    </div>
  )
}
