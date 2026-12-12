import { useState, useRef, useEffect } from 'react'
import { toast } from 'sonner'
import { Send, Sparkles, Wand2, Image as ImageIcon, CreditCard, CheckCircle2 } from 'lucide-react'
import { useConfigStore } from '@openpage/store/configStore'
import { useEditorStore } from '@openpage/store/editorStore'
import { useProjectsStore } from '@openpage/store/projectsStore'
import { refineSiteConfig } from '@openpage/lib/generate-site'
import { useOpenPagePersistence } from '@/components/studio/openpage/OpenPagePersistenceContext'
import { RESTAURANT_BRIEF_EXAMPLE } from '@/components/studio/openpage/OpenPagePromptHero'

interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  changes?: string[]
}

const QUICK_REFINEMENTS = [
  'Add a photo gallery',
  'Add customer payment details',
  'Add an FAQ section',
  'Add a Reservations page',
  'Make it feel warmer',
  'Make it lighter and minimal',
]

export function AgentPanel() {
  const config = useConfigStore((s) => s.config)
  const setConfig = useConfigStore((s) => s.setConfig)
  const setGenerating = useEditorStore((s) => s.setGenerating)
  const isGenerating = useEditorStore((s) => s.isGenerating)
  const lastBuildSummary = useEditorStore((s) => s.lastBuildSummary)
  const activeProjectId = useEditorStore((s) => s.activeProjectId)
  const setRightTab = useEditorStore((s) => s.setRightTab)
  const setMobilePanel = useEditorStore((s) => s.setMobilePanel)
  const updateProjectConfig = useProjectsStore((s) => s.updateProjectConfig)
  const { websiteId } = useOpenPagePersistence()

  const [brief, setBrief] = useState('')
  const [refineInput, setRefineInput] = useState('')
  const [refining, setRefining] = useState(false)
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Describe your ideal website below to build a fresh multi-page layout, or send a refinement instruction to update sections, pages, or visual theme.',
    },
  ])
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages])

  function handleFullBuild(event: React.FormEvent) {
    event.preventDefault()
    const trimmed = brief.trim()
    if (trimmed.length < 8 || isGenerating) {
      toast.error('Describe the website you want in at least a short sentence.')
      return
    }
    setMessages((prev) => [
      ...prev,
      { id: `user-build-${Date.now()}`, role: 'user', text: `Build full website: ${trimmed}` },
    ])
    setGenerating(trimmed)
    setBrief('')
  }

  async function handleRefine(text?: string) {
    const prompt = (text ?? refineInput).trim()
    if (!prompt || refining || isGenerating) return
    setRefineInput('')
    setMessages((prev) => [...prev, { id: `user-${Date.now()}`, role: 'user', text: prompt }])
    setRefining(true)
    try {
      const result = await refineSiteConfig(prompt, config, websiteId)
      setConfig(result.config)
      if (activeProjectId) updateProjectConfig(activeProjectId, result.config)
      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-${Date.now()}`,
          role: 'assistant',
          text: result.reply || 'Updated your Website Studio draft.',
          changes: result.changes,
        },
      ])
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not refine this website.'
      setMessages((prev) => [...prev, { id: `err-${Date.now()}`, role: 'assistant', text: message }])
      toast.error(message)
    } finally {
      setRefining(false)
    }
  }

  function openMediaPanel() {
    setRightTab('media')
    setMobilePanel('media')
  }

  function openPaymentsPanel() {
    setRightTab('payments')
    setMobilePanel('payments')
  }

  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      {/* Full Brief Generator */}
      <form onSubmit={handleFullBuild} className="p-3 border-b border-border-default bg-bg-2/50 space-y-2">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-green flex items-center gap-1">
            <Sparkles size={11} /> Describe Your Ideal Website
          </span>
          <button
            type="button"
            onClick={() => setBrief(RESTAURANT_BRIEF_EXAMPLE)}
            className="text-[10px] text-text-2 hover:text-green underline"
          >
            Restaurant example
          </button>
        </div>
        <textarea
          rows={3}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          placeholder="Describe your business, pages, style, photos, and M-Pesa / card payments..."
          disabled={isGenerating}
          className="w-full rounded-md border border-border-default bg-bg-2 px-2.5 py-2 text-[11.5px] text-text-0 placeholder:text-text-3 outline-none focus:border-green resize-y"
        />
        <button
          type="submit"
          disabled={isGenerating || brief.trim().length < 8}
          className="w-full py-2 rounded-md bg-green text-black text-[11.5px] font-semibold hover:bg-green-dim disabled:opacity-40 transition-colors flex items-center justify-center gap-1.5"
        >
          <Wand2 size={12} />
          {isGenerating ? 'Building website…' : 'Let JATA Build It'}
        </button>
      </form>

      {/* Latest build interpretation summary */}
      {lastBuildSummary ? (
        <div className="px-3 py-2 border-b border-border-subtle bg-green/5 space-y-1 text-[10.5px]">
          <p className="font-semibold text-green flex items-center gap-1">
            <CheckCircle2 size={11} /> Built ({lastBuildSummary.interpretedStyle || 'Website Studio draft'})
          </p>
          {lastBuildSummary.pagesCreated && lastBuildSummary.pagesCreated.length > 0 ? (
            <p className="text-text-2">Pages: {lastBuildSummary.pagesCreated.join(' · ')}</p>
          ) : null}
          <div className="flex flex-wrap gap-1.5 pt-1">
            <button
              type="button"
              onClick={openMediaPanel}
              className="inline-flex items-center gap-1 rounded border border-border-default bg-bg-2 px-2 py-0.5 text-[10px] text-text-1 hover:border-green hover:text-text-0"
            >
              <ImageIcon size={10} /> Images ({lastBuildSummary.usedUploadedPhotosCount ?? 0})
            </button>
            <button
              type="button"
              onClick={openPaymentsPanel}
              className="inline-flex items-center gap-1 rounded border border-border-default bg-bg-2 px-2 py-0.5 text-[10px] text-text-1 hover:border-green hover:text-text-0"
            >
              <CreditCard size={10} /> Payments ({lastBuildSummary.paymentMethodsIncluded?.length ?? 0})
            </button>
          </div>
        </div>
      ) : null}

      {/* Conversational refinement thread */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`text-[11.5px] leading-relaxed rounded-lg px-2.5 py-2 ${
              msg.role === 'user'
                ? 'bg-green-glow text-text-0 border border-green/20 ml-3'
                : 'bg-bg-2 text-text-1 border border-border-subtle mr-2'
            }`}
          >
            {msg.role === 'assistant' && (
              <div className="flex items-center gap-1 text-[9.5px] text-green font-semibold uppercase tracking-wider mb-1">
                <Sparkles size={10} />
                JATA Website Studio
              </div>
            )}
            <p>{msg.text}</p>
            {msg.changes && msg.changes.length > 0 ? (
              <ul className="mt-1.5 list-disc pl-4 space-y-0.5 text-[10.5px] text-text-2">
                {msg.changes.map((c) => <li key={c}>{c}</li>)}
              </ul>
            ) : null}
          </div>
        ))}
      </div>

      {/* Quick refinements */}
      <div className="px-3 pb-2 flex flex-wrap gap-1">
        {QUICK_REFINEMENTS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={refining || isGenerating}
            onClick={() => void handleRefine(s)}
            className="text-[10px] px-2 py-1 rounded bg-bg-2 border border-border-default text-text-2 hover:text-text-0 hover:border-border-hover transition-colors disabled:opacity-40"
          >
            {s}
          </button>
        ))}
      </div>

      {/* Refinement Input */}
      <div className="p-2.5 border-t border-border-default">
        <div className="flex gap-1.5">
          <input
            type="text"
            value={refineInput}
            onChange={(e) => setRefineInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleRefine() }}
            placeholder="Refine this site (e.g. Add a Menu page)..."
            disabled={refining || isGenerating}
            className="flex-1 px-2.5 py-1.5 rounded-md border border-border-default bg-bg-2 text-text-0 text-[11.5px] outline-none focus:border-green placeholder:text-text-3"
          />
          <button
            type="button"
            onClick={() => void handleRefine()}
            disabled={!refineInput.trim() || refining || isGenerating}
            aria-label="Send refinement instruction"
            className="px-2.5 py-1.5 rounded-md bg-green text-black hover:bg-green-dim transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <Send size={12} />
          </button>
        </div>
      </div>
    </div>
  )
}
