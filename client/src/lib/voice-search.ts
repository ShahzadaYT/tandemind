// Looking a question up on the web before a model answers it: used by the Web search button, voice search and voice mode.

import { searchContextMessage, searchProviderName, type SearchResult } from './search'
import type { WebSearchMeta } from './playground-conversations'

export async function searchWeb(query: string, headers: Record<string, string>, signal: AbortSignal): Promise<{ context: string; meta: WebSearchMeta } | null> {
  const start = Date.now()
  const base = import.meta.env.BASE_URL.replace(/\/$/, '')
  const res = await fetch(`${base}/v1/search`, { method: 'POST', headers, body: JSON.stringify({ query, max_results: 5 }), signal })
  if (!res.ok) {
    const err = await res.json().catch(() => null) as { error?: { message?: string }; message?: string } | null
    throw new Error(err?.error?.message ?? err?.message ?? `HTTP ${res.status}`)
  }
  const found = await res.json() as SearchResult
  if (found.results.length === 0) return null
  return {
    context: searchContextMessage(found),
    meta: { engine: searchProviderName(found.provider), latency: Date.now() - start, sources: found.results.map(r => ({ title: r.title, url: r.url })) },
  }
}
