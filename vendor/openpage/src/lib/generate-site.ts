import type { SiteConfig } from '@openpage/blocks/types'

export interface NativeBuildSummaryClient {
  interpretedGoal?: string
  interpretedStyle?: string
  pagesCreated?: string[]
  usedUploadedPhotosCount?: number
  usedCatalogueItemsCount?: number
  paymentMethodsIncluded?: string[]
  missingFacts?: string[]
  guardrails?: string[]
  directionNote?: string | null
  providerLabel?: string
}

export interface GenerateResult {
  config: SiteConfig
  source: 'ai' | 'template'
  reply?: string
  changes?: string[]
  suggestions?: string[]
  directionNote?: string | null
  buildSummary?: NativeBuildSummaryClient | null
}

/**
 * Generates an OpenPage SiteConfig through JATA's tenant-authorised server adapter.
 * No browser-side API keys or third-party client requests are used.
 */
export async function generateSiteConfig(
  prompt: string,
  websiteId?: string | null,
  signal?: AbortSignal,
): Promise<GenerateResult> {
  if (!websiteId) throw new Error('Open a JATA website before generating a layout.')
  const response = await fetch('/api/studio/openpage/native-generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ websiteId, prompt, mode: 'generate' }),
    signal,
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.config) {
    throw new Error(typeof data.error === 'string' ? data.error : 'Website generation failed.')
  }
  return {
    config: data.config as SiteConfig,
    source: data.source === 'ai' ? 'ai' : 'template',
    reply: typeof data.reply === 'string' ? data.reply : undefined,
    changes: Array.isArray(data.changes) ? data.changes : undefined,
    suggestions: Array.isArray(data.suggestions) ? data.suggestions : undefined,
    directionNote: typeof data.directionNote === 'string' ? data.directionNote : null,
    buildSummary: data.buildSummary ?? null,
  }
}

/**
 * Refines an active OpenPage SiteConfig conversationally through JATA's server endpoint.
 */
export async function refineSiteConfig(
  prompt: string,
  currentConfig: SiteConfig,
  websiteId?: string | null,
  signal?: AbortSignal,
): Promise<GenerateResult> {
  if (!websiteId) throw new Error('Open a JATA website before refining.')
  const response = await fetch('/api/studio/openpage/native-generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ websiteId, prompt, mode: 'refine', currentConfig }),
    signal,
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.config) {
    throw new Error(typeof data.error === 'string' ? data.error : 'Website refinement failed.')
  }
  return {
    config: data.config as SiteConfig,
    source: data.source === 'ai' ? 'ai' : 'template',
    reply: typeof data.reply === 'string' ? data.reply : undefined,
    changes: Array.isArray(data.changes) ? data.changes : undefined,
    suggestions: Array.isArray(data.suggestions) ? data.suggestions : undefined,
    directionNote: typeof data.directionNote === 'string' ? data.directionNote : null,
    buildSummary: data.buildSummary ?? null,
  }
}
