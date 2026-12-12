"use client";

import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import type { BlockConfig } from '../types'
import { CheckCircle2, Mail } from 'lucide-react'
import { useSiteInteraction } from '../SiteInteractionContext'

interface NewsletterProps {
  title?: string
  subtitle?: string
  buttonText?: string
  socialProof?: string
}

export function NewsletterBlock({ block }: { block: BlockConfig }) {
  const props = block.props as unknown as NewsletterProps
  const interaction = useSiteInteraction()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!interaction.interactive) return
    const trimmed = email.trim()
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Please enter a valid email address.')
      setStatusMessage(null)
      return
    }
    setError(null)
    setStatusMessage(null)

    if (interaction.siteMode === 'business' && !interaction.preview && interaction.businessSlug) {
      setBusy(true)
      try {
        const requestKey =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `nl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const response = await fetch('/api/public/enquiry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: interaction.businessSlug,
            requestKey,
            website: '',
            customerName: 'Website Subscriber',
            contactMethod: 'EMAIL',
            contactValue: trimmed,
            subject: 'Newsletter & Updates Signup',
            message: `Subscribed via website newsletter form (${trimmed}).`,
          }),
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          const msg = typeof data.error === 'string' ? data.error : 'Could not record your signup. Please try again.'
          setError(msg)
          toast.error(msg)
          return
        }
        const refText = typeof data.reference === 'string' && data.reference ? ` (${data.reference})` : ''
        const msg = `You're subscribed!${refText}`
        setStatusMessage(msg)
        toast.success(msg)
        setEmail('')
      } catch {
        const msg = 'Unable to reach the server right now. Please try again.'
        setError(msg)
        toast.error(msg)
      } finally {
        setBusy(false)
      }
      return
    }

    const msg = interaction.preview
      ? 'Draft preview — subscription form validated. Once published, signups save to your Business Hub.'
      : 'Sample subscription recorded (illustrative demo — no email was stored).'
    setStatusMessage(msg)
    toast.success(msg)
    setEmail('')
  }

  return (
    <section className="px-6 @md:px-10 py-12 @md:py-16">
      <div className="max-w-xl mx-auto text-center">
        <div className="reveal-scale reveal-d1 w-12 h-12 rounded-xl bg-green/10 border border-green/20 flex items-center justify-center text-green mx-auto mb-4">
          <Mail size={22} />
        </div>
        <h2 className="reveal-fade-up reveal-d2 text-xl @md:text-2xl font-bold tracking-tight mb-2">
          {props.title || 'Stay in the loop'}
        </h2>
        <p className="reveal-fade-up reveal-d3 text-text-2 text-sm mb-6">
          {props.subtitle || 'Get updates on new features and releases. No spam, ever.'}
        </p>

        <form onSubmit={handleSubmit} noValidate className="reveal-fade-up reveal-d4 flex gap-2 max-w-sm mx-auto">
          <input
            type="email"
            aria-label="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="flex-1 px-4 py-2.5 rounded-lg border border-border-default bg-bg-2 text-text-0 text-[13px] outline-none focus:border-green placeholder:text-text-3 transition-colors"
          />
          <button
            type="submit"
            disabled={busy}
            className="px-5 py-2.5 rounded-lg bg-green text-black text-sm font-semibold hover:bg-green-dim transition-all shrink-0 disabled:opacity-60"
          >
            {busy ? 'Saving…' : (props.buttonText || 'Subscribe')}
          </button>
        </form>

        {error && (
          <p role="alert" className="text-[12px] text-status-red mt-3">
            {error}
          </p>
        )}
        {statusMessage && (
          <p role="status" className="inline-flex items-center gap-1.5 text-[12px] text-green mt-3">
            <CheckCircle2 size={14} />
            <span>{statusMessage}</span>
          </p>
        )}

        {props.socialProof && (
          <p className="text-[11px] text-text-3 mt-3">{props.socialProof}</p>
        )}
        {!props.socialProof && (
          <p className="text-[11px] text-text-3 mt-3">Join 2,000+ developers and designers</p>
        )}
      </div>
    </section>
  )
}
