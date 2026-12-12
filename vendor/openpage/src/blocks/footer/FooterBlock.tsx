"use client";

import type { BlockConfig } from '../types'
import { useSiteInteraction } from '../SiteInteractionContext'

type FooterLinkItem = string | { label: string; href?: string }

interface FooterProps {
  logo: string
  logoImage?: string
  copyright: string
  links: FooterLinkItem[]
  columns?: { title: string; links: FooterLinkItem[] }[]
}

function FooterLink({ item, className }: { item: FooterLinkItem; className: string }) {
  const interaction = useSiteInteraction()
  const label = typeof item === 'string' ? item : item.label
  const explicitHref = typeof item === 'string' ? undefined : item.href
  const target = interaction.resolveLinkTarget(label, explicitHref)

  return (
    <a
      href={target.href}
      target={target.external ? '_blank' : undefined}
      rel={target.external ? 'noopener noreferrer' : undefined}
      data-openpage-footer-link={label}
      onClick={(e) => interaction.handleTargetClick(e, target)}
      className={className}
    >
      {label}
    </a>
  )
}

function FooterLogo({ logo, logoImage, size = 'sm' }: { logo: string; logoImage?: string; size?: 'sm' | 'md' }) {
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
      className="inline-flex items-center gap-2 hover:opacity-90 transition-opacity"
    >
      {logoImage ? (
        <img src={logoImage} alt={logo} className={size === 'md' ? 'h-7 w-auto object-contain' : 'h-6 w-auto object-contain'} />
      ) : (
        <div className={`${size === 'md' ? 'w-7 h-7' : 'w-6 h-6'} rounded-md bg-green/10 flex items-center justify-center`}>
          <div className={`${size === 'md' ? 'w-3.5 h-3.5' : 'w-3 h-3'} rounded-full bg-green`} />
        </div>
      )}
      <span className={size === 'md' ? 'text-sm font-semibold' : 'text-sm font-semibold text-text-1'}>{logo}</span>
    </a>
  )
}

function FooterSimple({ props }: { props: FooterProps }) {
  const links = props.links || []

  return (
    <footer className="px-6 @md:px-10 py-8 border-t border-border-subtle">
      <div className="flex flex-col @lg:flex-row items-center justify-between gap-4">
        <FooterLogo logo={props.logo} logoImage={props.logoImage} />

        <div className="flex flex-wrap items-center justify-center gap-4">
          {links.map((link, i) => (
            <FooterLink
              key={i}
              item={link}
              className="text-[12px] text-text-3 hover:text-text-1 transition-colors cursor-pointer"
            />
          ))}
        </div>

        <span className="text-[11px] text-text-3">{props.copyright}</span>
      </div>
    </footer>
  )
}

function FooterMultiColumn({ props }: { props: FooterProps }) {
  const interaction = useSiteInteraction()
  const links = props.links || []

  const derivedColumns: { title: string; links: FooterLinkItem[] }[] = props.columns
    ? props.columns
    : interaction.pages.length > 0
      ? [
          {
            title: 'Pages',
            links: interaction.pages.map((p) => ({ label: p.name, href: p.path })),
          },
          ...(links.length > 0 ? [{ title: 'Navigation', links }] : []),
        ]
      : links.length > 0
        ? [{ title: 'Navigation', links }]
        : [
            { title: 'Product', links: ['Features', 'Pricing', 'About', 'Contact'] },
          ]

  return (
    <footer className="px-6 @md:px-10 py-12 border-t border-border-subtle">
      <div className="grid grid-cols-2 @2xl:grid-cols-5 gap-8 mb-10">
        {/* Brand column */}
        <div className="col-span-2 @2xl:col-span-2">
          <div className="mb-3">
            <FooterLogo logo={props.logo} logoImage={props.logoImage} size="md" />
          </div>
          <p className="text-[12px] text-text-3 leading-relaxed max-w-[260px]">
            {props.copyright}
          </p>
        </div>

        {/* Link columns */}
        {derivedColumns.map((col, i) => (
          <div key={i}>
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-text-2 mb-3">
              {col.title}
            </h4>
            <ul className="space-y-2">
              {col.links.map((link, j) => (
                <li key={j}>
                  <FooterLink
                    item={link}
                    className="text-[12.5px] text-text-3 hover:text-text-1 transition-colors cursor-pointer"
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {/* Bottom bar */}
      <div className="pt-6 border-t border-border-subtle flex flex-col @lg:flex-row items-center justify-between gap-3">
        <span className="text-[11px] text-text-3">{props.copyright}</span>
        <div className="flex flex-wrap items-center gap-4">
          {links.map((link, i) => (
            <FooterLink
              key={i}
              item={link}
              className="text-[11px] text-text-3 hover:text-text-1 transition-colors cursor-pointer"
            />
          ))}
        </div>
      </div>
    </footer>
  )
}

function FooterMinimal({ props }: { props: FooterProps }) {
  const links = props.links || []

  return (
    <footer className="px-6 @md:px-10 py-6">
      <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-text-3">
        <span>{props.copyright}</span>
        {links.length > 0 && <span className="mx-1">|</span>}
        {links.map((link, i) => (
          <span key={i} className="inline-flex items-center">
            <FooterLink item={link} className="hover:text-text-1 transition-colors cursor-pointer" />
            {i < links.length - 1 && <span className="mx-1">|</span>}
          </span>
        ))}
      </div>
    </footer>
  )
}

export function FooterBlock({ block }: { block: BlockConfig }) {
  const props = block.props as unknown as FooterProps

  switch (block.variant) {
    case 'multi-column':
      return <FooterMultiColumn props={props} />
    case 'minimal':
      return <FooterMinimal props={props} />
    default:
      return <FooterSimple props={props} />
  }
}
