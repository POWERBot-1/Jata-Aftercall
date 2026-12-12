"use client";

import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import type { BlockConfig } from '../types'
import { CheckCircle2, Send } from 'lucide-react'
import { useSiteInteraction } from '../SiteInteractionContext'

interface ContactProps {
  title?: string
  subtitle?: string
}

export function ContactBlock({ block }: { block: BlockConfig }) {
  const props = block.props as unknown as ContactProps
  const interaction = useSiteInteraction()
  const baseId = useId()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [messageDraft, setMessageDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [aiReply, setAiReply] = useState<string | null>(null)

  const message =
    messageDraft !== null
      ? messageDraft
      : interaction.selectedInquiryTopic
        ? `Enquiry about: ${interaction.selectedInquiryTopic}`
        : ''

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!interaction.interactive) return

    const trimmedName = name.trim()
    const trimmedEmail = email.trim()
    const trimmedPhone = phone.trim()
    const trimmedMessage = message.trim()

    if (!trimmedName || !trimmedEmail || !trimmedMessage) {
      setError('Please enter your name, email address, and message.')
      setStatusMessage(null)
      setAiReply(null)
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError('Please enter a valid email address.')
      setStatusMessage(null)
      setAiReply(null)
      return
    }

    setError(null)
    setStatusMessage(null)
    setAiReply(null)

    // Published business page: send a real enquiry to the Smart Customer Hub + Master Orchestration
    if (interaction.siteMode === 'business' && !interaction.preview && interaction.businessSlug) {
      setBusy(true)
      try {
        const requestKey =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const response = await fetch('/api/public/enquiry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: interaction.businessSlug,
            requestKey,
            website: '',
            customerName: trimmedName,
            contactMethod: 'EMAIL',
            contactValue: trimmedEmail,
            ...(trimmedPhone ? { customerPhone: trimmedPhone } : {}),
            ...(interaction.selectedInquiryTopic ? { subject: interaction.selectedInquiryTopic } : {}),
            message: trimmedMessage,
          }),
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          const msg = typeof data.error === 'string' ? data.error : 'We could not send your message. Please try again.'
          setError(msg)
          toast.error(msg)
          return
        }
        const refText = typeof data.reference === 'string' && data.reference ? ` Reference: ${data.reference}.` : ''
        const escalated = Boolean(data.orchestration?.escalatedToHuman)
        const confirmation = escalated
          ? `Message sent and routed to the business team for follow-up.${refText}`
          : `Message sent! We'll be in touch soon.${refText}`
        setStatusMessage(confirmation)
        if (typeof data.orchestration?.assistantReply === 'string' && data.orchestration.assistantReply.trim()) {
          setAiReply(data.orchestration.assistantReply.trim())
        }
        toast.success(confirmation)
        setName('')
        setEmail('')
        setPhone('')
        setMessageDraft('')
      } catch {
        const msg = 'Unable to reach the server right now. Please try again.'
        setError(msg)
        toast.error(msg)
      } finally {
        setBusy(false)
      }
      return
    }

    // Showcase or Draft preview mode: validate and confirm honestly without persisting customer data
    const confirmation = interaction.preview
      ? 'Draft preview — message validated. Once published, visitor enquiries are sent to your Business Hub.'
      : 'Sample enquiry received (illustrative demo — no personal data was stored).'
    setStatusMessage(confirmation)
    toast.success(confirmation)
    setName('')
    setEmail('')
    setPhone('')
    setMessageDraft('')
  }

  return (
    <section className="px-6 @md:px-10 py-16 @md:py-20">
      <div className="max-w-lg mx-auto">
        <div className="reveal-fade-up reveal-d1 text-center mb-8">
          <h2 className="text-2xl @md:text-3xl font-bold tracking-tight mb-2">
            {props.title || 'Get in Touch'}
          </h2>
          {props.subtitle && (
            <p className="text-text-2 text-sm">{props.subtitle}</p>
          )}
        </div>

        <form onSubmit={handleSubmit} noValidate className="reveal-fade-up reveal-d2 space-y-4">
          <div className="grid grid-cols-1 @sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${baseId}-name`} className="block text-[11.5px] text-text-2 mb-1.5 font-medium">Name</label>
              <input
                id={`${baseId}-name`}
                name="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                className="w-full px-3 py-2.5 rounded-lg border border-border-default bg-bg-2 text-text-0 text-[13px] outline-none focus:border-green placeholder:text-text-3 transition-colors"
              />
            </div>
            <div>
              <label htmlFor={`${baseId}-email`} className="block text-[11.5px] text-text-2 mb-1.5 font-medium">Email</label>
              <input
                id={`${baseId}-email`}
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3 py-2.5 rounded-lg border border-border-default bg-bg-2 text-text-0 text-[13px] outline-none focus:border-green placeholder:text-text-3 transition-colors"
              />
            </div>
          </div>
          <div>
            <label htmlFor={`${baseId}-phone`} className="block text-[11.5px] text-text-2 mb-1.5 font-medium">
              Phone / WhatsApp <span className="text-text-3 font-normal">(optional, for faster follow-up)</span>
            </label>
            <input
              id={`${baseId}-phone`}
              name="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+254 7XX XXX XXX"
              className="w-full px-3 py-2.5 rounded-lg border border-border-default bg-bg-2 text-text-0 text-[13px] outline-hidden focus:border-green placeholder:text-text-3 transition-colors"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-message`} className="block text-[11.5px] text-text-2 mb-1.5 font-medium">Message</label>
            <textarea
              id={`${baseId}-message`}
              name="message"
              rows={4}
              value={message}
              onChange={(e) => setMessageDraft(e.target.value)}
              placeholder="How can we help?"
              className="w-full px-3 py-2.5 rounded-lg border border-border-default bg-bg-2 text-text-0 text-[13px] outline-hidden focus:border-green placeholder:text-text-3 resize-y transition-colors"
            />
          </div>
          {error && (
            <p role="alert" className="text-[12.5px] text-status-red bg-status-red/10 border border-status-red/30 rounded-lg px-3 py-2">
              {error}
            </p>
          )}
          {statusMessage && (
            <div role="status" className="space-y-2 text-[12.5px] text-green bg-green/10 border border-green/30 rounded-lg px-3 py-2.5">
              <p className="flex items-start gap-2">
                <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                <span>{statusMessage}</span>
              </p>
              {aiReply && (
                <div
                  data-frontdesk-triage-reply="true"
                  className="rounded-md border border-border-default bg-bg-2 px-3 py-2 text-[12px] text-text-1"
                >
                  <p className="text-[10.5px] font-semibold uppercase tracking-wide text-text-3 mb-1">
                    AI Front Desk Response
                  </p>
                  <p>{aiReply}</p>
                </div>
              )}
            </div>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 rounded-lg bg-green text-black text-sm font-semibold hover:bg-green-dim transition-all hover:accent-glow-lg flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <Send size={14} />
            {busy ? 'Sending…' : 'Send Message'}
          </button>
        </form>
      </div>
    </section>
  )
}
