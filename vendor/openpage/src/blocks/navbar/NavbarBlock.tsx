"use client";

import { useState } from 'react'
import type { BlockConfig } from '../types'
import { Menu, X } from 'lucide-react'
import { useSiteInteraction } from '../SiteInteractionContext'

interface NavbarProps {
  logo: string
  logoImage?: string
  links: string[]
  ctaText: string
  ctaUrl?: string
}

function NavbarLogo({ logo, logoImage }: { logo: string; logoImage?: string }) {
  const interaction = useSiteInteraction()
  const homeTarget = {
    href: interaction.resolveHomeHref(),
    external: false,
    isCurrentPage: interaction.currentPagePath === '/',
  }

  return (
    <a
      href={homeTarget.href}
      onClick={(e) => interaction.handleTargetClick(e, homeTarget)}
      className="flex items-center gap-2 hover:opacity-90 transition-opacity"
      data-openpage-nav-logo="true"
    >
      {logoImage ? (
        <img src={logoImage} alt={logo} className="h-8 w-auto object-contain" />
      ) : (
        <div className="w-8 h-8 rounded-lg bg-green/10 flex items-center justify-center">
          <div className="w-4 h-4 rounded-full bg-green" />
        </div>
      )}
      <span className="font-semibold text-[15px] text-text-0 tracking-tight">{logo}</span>
    </a>
  )
}

function NavbarLinkItem({
  link,
  onSelect,
  mobile = false,
}: {
  link: string
  onSelect?: () => void
  mobile?: boolean
}) {
  const interaction = useSiteInteraction()
  const target = interaction.resolveLinkTarget(link)

  return (
    <a
      href={target.href}
      target={target.external ? '_blank' : undefined}
      rel={target.external ? 'noopener noreferrer' : undefined}
      aria-current={target.isCurrentPage ? 'page' : undefined}
      data-openpage-nav-link={link}
      onClick={(e) => {
        interaction.handleTargetClick(e, target)
        onSelect?.()
      }}
      className={
        mobile
          ? `block px-3 py-2 rounded-lg text-[13.5px] font-medium transition-colors ${
              target.isCurrentPage
                ? 'bg-green/15 text-green'
                : 'text-text-1 hover:text-text-0 hover:bg-bg-3'
            }`
          : `text-[13px] transition-colors cursor-pointer ${
              target.isCurrentPage
                ? 'text-text-0 font-semibold'
                : 'text-text-2 hover:text-text-0'
            }`
      }
    >
      {link}
    </a>
  )
}

function NavbarCta({
  ctaText,
  ctaUrl,
  className = '',
  onSelect,
}: {
  ctaText?: string
  ctaUrl?: string
  className?: string
  onSelect?: () => void
}) {
  const interaction = useSiteInteraction()
  if (!ctaText || !ctaText.trim()) return null
  const target = interaction.resolveActionTarget(ctaText, 'cta', ctaUrl)

  return (
    <a
      href={target.href}
      target={target.external ? '_blank' : undefined}
      rel={target.external ? 'noopener noreferrer' : undefined}
      data-openpage-nav-cta="true"
      onClick={(e) => {
        interaction.handleTargetClick(e, target, { topic: ctaText, focusForm: true })
        onSelect?.()
      }}
      className={`inline-flex items-center justify-center px-4 py-2 rounded-lg bg-green text-black text-[13px] font-semibold hover:bg-green-dim transition-colors ${className}`.trim()}
    >
      {ctaText}
    </a>
  )
}

function MobileMenuDrawer({
  open,
  links,
  ctaText,
  ctaUrl,
  onClose,
}: {
  open: boolean
  links: string[]
  ctaText?: string
  ctaUrl?: string
  onClose: () => void
}) {
  if (!open) return null
  return (
    <div
      data-openpage-mobile-menu="true"
      className="@2xl:hidden px-6 pb-4 pt-2 border-t border-border-subtle bg-bg-1 space-y-1.5"
    >
      {links.map((link, i) => (
        <NavbarLinkItem key={i} link={link} mobile onSelect={onClose} />
      ))}
      {ctaText && ctaText.trim() && (
        <div className="pt-2">
          <NavbarCta ctaText={ctaText} ctaUrl={ctaUrl} className="w-full" onSelect={onClose} />
        </div>
      )}
    </div>
  )
}

function NavbarDefault({ props }: { props: NavbarProps }) {
  const { logo, logoImage, links = [], ctaText, ctaUrl } = props
  const interaction = useSiteInteraction()
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <header className="relative">
      <nav aria-label={`${logo || 'Site'} navigation`} className="px-6 @md:px-10 py-4 flex items-center justify-between gap-4">
        <NavbarLogo logo={logo} logoImage={logoImage} />

        {/* Desktop nav links */}
        <div className="hidden @2xl:flex items-center gap-6">
          {links.map((link, i) => (
            <NavbarLinkItem key={i} link={link} />
          ))}
        </div>

        {/* CTA + mobile menu */}
        <div className="flex items-center gap-3">
          <NavbarCta ctaText={ctaText} ctaUrl={ctaUrl} />
          {(links.length > 0 || (ctaText && ctaText.trim())) && (
            <button
              type="button"
              aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileOpen}
              data-openpage-mobile-toggle="true"
              onClick={(e) => {
                if (!interaction.interactive) {
                  e.preventDefault()
                  return
                }
                setMobileOpen((prev) => !prev)
              }}
              className="@2xl:hidden w-9 h-9 rounded-lg border border-border-default flex items-center justify-center text-text-2 hover:text-text-0 hover:bg-bg-3 transition-colors"
            >
              {mobileOpen ? <X size={16} /> : <Menu size={16} />}
            </button>
          )}
        </div>
      </nav>
      <MobileMenuDrawer
        open={mobileOpen}
        links={links}
        ctaText={ctaText}
        ctaUrl={ctaUrl}
        onClose={() => setMobileOpen(false)}
      />
    </header>
  )
}

function NavbarCentered({ props }: { props: NavbarProps }) {
  const { logo, logoImage, links = [], ctaText, ctaUrl } = props
  const interaction = useSiteInteraction()
  const [mobileOpen, setMobileOpen] = useState(false)
  const mid = Math.ceil(links.length / 2)
  const leftLinks = links.slice(0, mid)
  const rightLinks = links.slice(mid)

  return (
    <header className="relative">
      <nav aria-label={`${logo || 'Site'} navigation`} className="px-6 @md:px-10 py-4 flex items-center justify-between gap-4">
        {/* Left links */}
        <div className="hidden @2xl:flex items-center gap-6 flex-1">
          {leftLinks.map((link, i) => (
            <NavbarLinkItem key={i} link={link} />
          ))}
        </div>

        {/* Center logo */}
        <NavbarLogo logo={logo} logoImage={logoImage} />

        {/* Right links + CTA */}
        <div className="hidden @2xl:flex items-center gap-6 flex-1 justify-end">
          {rightLinks.map((link, i) => (
            <NavbarLinkItem key={i} link={link} />
          ))}
          <NavbarCta ctaText={ctaText} ctaUrl={ctaUrl} className="ml-2" />
        </div>

        {/* Mobile menu */}
        {(links.length > 0 || (ctaText && ctaText.trim())) && (
          <button
            type="button"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            data-openpage-mobile-toggle="true"
            onClick={(e) => {
              if (!interaction.interactive) {
                e.preventDefault()
                return
              }
              setMobileOpen((prev) => !prev)
            }}
            className="@2xl:hidden w-9 h-9 rounded-lg border border-border-default flex items-center justify-center text-text-2 hover:text-text-0 hover:bg-bg-3 transition-colors"
          >
            {mobileOpen ? <X size={16} /> : <Menu size={16} />}
          </button>
        )}
      </nav>
      <MobileMenuDrawer
        open={mobileOpen}
        links={links}
        ctaText={ctaText}
        ctaUrl={ctaUrl}
        onClose={() => setMobileOpen(false)}
      />
    </header>
  )
}

export function NavbarBlock({ block }: { block: BlockConfig }) {
  const props = block.props as unknown as NavbarProps

  switch (block.variant) {
    case 'centered':
      return <NavbarCentered props={props} />
    default:
      return <NavbarDefault props={props} />
  }
}
