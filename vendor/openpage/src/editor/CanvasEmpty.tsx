import { Plus, Image as ImageIcon, CreditCard } from 'lucide-react'
import { toast } from 'sonner'
import { useConfigStore } from '@openpage/store/configStore'
import { useEditorStore } from '@openpage/store/editorStore'
import { blockMetadata } from '@openpage/lib/block-metadata'
import type { BlockConfig } from '@openpage/blocks/types'
import { OpenPagePromptHero } from '@/components/studio/openpage/OpenPagePromptHero'

export function CanvasEmpty() {
  const addBlock = useConfigStore((s) => s.addBlock)
  const selectBlock = useEditorStore((s) => s.selectBlock)
  const setGenerating = useEditorStore((s) => s.setGenerating)
  const isGenerating = useEditorStore((s) => s.isGenerating)
  const setRightTab = useEditorStore((s) => s.setRightTab)
  const setMobilePanel = useEditorStore((s) => s.setMobilePanel)

  function handleAddBlock() {
    const heroMeta = blockMetadata.find((b) => b.type === 'hero')!
    const block: BlockConfig = {
      id: `block-${Date.now()}`,
      type: heroMeta.type,
      variant: heroMeta.variants[0],
      props: { ...heroMeta.defaultProps },
    }
    addBlock(block)
    selectBlock(block.id)
    toast('Hero block added')
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-8 relative z-[1]">
      <div className="mx-auto flex max-w-3xl flex-col items-center gap-5">
        <OpenPagePromptHero
          mode="inline"
          compact
          busy={isGenerating}
          onGenerate={(prompt) => setGenerating(prompt)}
        />

        <div className="flex flex-wrap items-center justify-center gap-2 text-center">
          <span className="text-[12px] text-text-3">Or start visually block by block:</span>
          <button
            type="button"
            onClick={handleAddBlock}
            className="px-3.5 py-1.5 rounded-md bg-green text-black text-[12px] font-semibold border border-green hover:bg-green-dim transition-colors flex items-center gap-1.5"
          >
            <Plus size={14} />
            Add Hero Block
          </button>
          <button
            type="button"
            onClick={() => { setRightTab('media'); setMobilePanel('media') }}
            className="px-3 py-1.5 rounded-md bg-bg-2 text-text-1 text-[12px] font-medium border border-border-default hover:border-border-hover hover:text-text-0 transition-colors flex items-center gap-1.5"
          >
            <ImageIcon size={13} />
            Upload / Generate Images
          </button>
          <button
            type="button"
            onClick={() => { setRightTab('payments'); setMobilePanel('payments') }}
            className="px-3 py-1.5 rounded-md bg-bg-2 text-text-1 text-[12px] font-medium border border-border-default hover:border-border-hover hover:text-text-0 transition-colors flex items-center gap-1.5"
          >
            <CreditCard size={13} />
            Configure Customer Payments
          </button>
        </div>
      </div>
    </div>
  )
}
