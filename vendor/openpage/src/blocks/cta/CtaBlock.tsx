"use client";

import type { BlockConfig } from '../types'
import { ArrowRight } from 'lucide-react'
import { useSiteInteraction } from '../SiteInteractionContext'

interface CtaProps {
  headline: string
  subheadline?: string
  buttonText: string
  buttonUrl?: string
}

function CtaAction({
  label,
  url,
  className,
}: {
  label?: string
  url?: string
  className: string
}) {
  const interaction = useSiteInteraction()
  if (!label || !label.trim()) return null
  const target = interaction.resolveActionTarget(label, 'cta', url)

  return (
    <a
      href={target.href}
      target={target.external ? '_blank' : undefined}
      rel={target.external ? 'noopener noreferrer' : undefined}
      data-openpage-cta-button="true"
      onClick={(e) => interaction.handleTargetClick(e, target, { topic: label, focusForm: true })}
      className={className}
    >
      {label}
      <ArrowRight size={16} />
    </a>
  )
}

function CtaSimple({ props }: { props: CtaProps }) {
  return (
    <section className="px-6 @md:px-10 py-16 @md:py-20 text-center relative overflow-hidden">
      {/* Background */}
      <div className="absolute inset-0 bg-gradient-to-b from-green/6 via-green/3 to-transparent pointer-events-none" />

      <div className="relative z-10">
        <h2 className="reveal-fade-up reveal-d1 text-2xl @md:text-3xl font-bold tracking-tight mb-3">
          {props.headline}
        </h2>
        {props.subheadline && (
          <p className="reveal-fade-up reveal-d2 text-text-2 text-sm mb-6 max-w-md mx-auto">
            {props.subheadline}
          </p>
        )}
        <div className="reveal-fade-up reveal-d3">
          <CtaAction
            label={props.buttonText}
            url={props.buttonUrl}
            className="px-8 py-3 rounded-lg bg-green text-black text-sm font-semibold hover:bg-green-dim transition-all hover:accent-glow-xl inline-flex items-center gap-2"
          />
        </div>
      </div>
    </section>
  )
}

function CtaSplit({ props }: { props: CtaProps }) {
  return (
    <section className="px-6 @md:px-10 py-12 @md:py-16">
      <div className="reveal-scale reveal-d1 flex flex-col @lg:flex-row items-center justify-between gap-6 p-8 rounded-xl bg-bg-2 border border-border-default relative overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-r from-green/5 to-transparent pointer-events-none" />
        <div className="relative z-10">
          <h2 className="text-xl @md:text-2xl font-bold tracking-tight mb-1">
            {props.headline}
          </h2>
          {props.subheadline && (
            <p className="text-text-2 text-sm">{props.subheadline}</p>
          )}
        </div>
        <CtaAction
          label={props.buttonText}
          url={props.buttonUrl}
          className="relative z-10 px-6 py-3 rounded-lg bg-green text-black text-sm font-semibold hover:bg-green-dim transition-all shrink-0 inline-flex items-center gap-2"
        />
      </div>
    </section>
  )
}

export function CtaBlock({ block }: { block: BlockConfig }) {
  const props = block.props as unknown as CtaProps

  switch (block.variant) {
    case 'split':
      return <CtaSplit props={props} />
    default:
      return <CtaSimple props={props} />
  }
}
