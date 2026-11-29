import type { ChatRequest, ChatResult, ModelPort } from '../kernel/types'
import { config } from '../config'
import { SystemStore } from '../store/system-store'
import { MockProvider } from './mock'
import { OpenAIProvider } from './openai'
import { AnthropicProvider } from './anthropic'
import { RateLimiter } from './retry'

export interface GatewayResult extends ChatResult {
  providerId: string
  route: string
  fallback?: string
  destination?: string
}


export function providerForService(service?: string): { providerId: string; model: string } | null {
  if (!service || service.startsWith('mock')) return null
  if (service === 'deepseek-flash') return { providerId: 'deepseek', model: 'deepseek-chat' }
  if (service === 'deepseek-v4-pro') return { providerId: 'deepseek', model: 'deepseek-reasoner' }
  if (service.startsWith('deepseek')) return { providerId: 'deepseek', model: service }
  if (service.startsWith('claude') || service.startsWith('anthropic')) return { providerId: 'anthropic', model: service.startsWith('claude') ? 'claude-sonnet-4-5' : service }
  if (service.startsWith('inner-qwen') || service.startsWith('ollama')) return { providerId: 'ollama', model: service.includes('qwen') ? 'qwen2.5' : service }
  return null
}

export class ProviderGateway {
  private mock = new MockProvider()
  private cache = new Map<string, ModelPort>()
  private limiter = new RateLimiter(config.providerQps, config.providerQps * 2)

  constructor(private system: SystemStore) {}

  invalidate(providerId: string) {
    this.cache.delete(providerId)
  }

  private adapter(providerId: string): ModelPort | undefined {
    if (this.cache.has(providerId)) return this.cache.get(providerId)
    const p = this.system.getProvider(providerId)
    if (!p) return undefined
    if (p.protocol === 'mock') return this.mock
    const key = this.system.providerKey(providerId)
    if (!key) return undefined
    let adapter: ModelPort
    if (p.protocol === 'anthropic') {
      adapter = new AnthropicProvider(providerId, { baseUrl: p.base_url ?? 'https://api.anthropic.com', apiKey: key })
    } else {
      adapter = new OpenAIProvider(providerId, { baseUrl: p.base_url ?? 'https://api.openai.com/v1', apiKey: key })
    }
    this.cache.set(providerId, adapter)
    return adapter
  }

  async stream(
    req: ChatRequest,
    handlers: { onText?: (d: string) => void; onReasoning?: (d: string) => void },
    signal?: AbortSignal,
  ): Promise<GatewayResult> {
    const routes = this.system.routes()
    const baseRoute = routes[`chat.${req.tier}`] ?? routes['chat.fast'] ?? { providerId: 'mock', engine: 'mock', model: 'mock-fast', locality: 'local' }
    const override = providerForService(req.meta.chatService)
    const canOverride = override && this.system.getProvider(override.providerId) && this.system.providerKey(override.providerId)
    const route = canOverride ? { ...baseRoute, providerId: override.providerId, model: override.model } : baseRoute
    const provider = this.system.getProvider(route.providerId)
    // Scope enforcement: `private` providers (the admin's keys) resolve to Mock for non-admin profiles.
    const prof = req.meta.profileId ? this.system.getProfile(req.meta.profileId) : undefined
    const scopeBlocked = Boolean(provider) && (provider!.scope ?? 'private') === 'private' && prof && prof.role !== 'admin'
    const useMock = config.mock || route.providerId === 'mock' || !provider || provider.protocol === 'mock' || !this.system.providerKey(route.providerId) || scopeBlocked
    if (useMock) {
      const result = await this.mock.stream({ ...req, model: route.model || 'mock-fast' }, handlers, signal)
      return { ...result, providerId: 'mock', route: `chat.${req.tier}`, model: route.model || 'mock-fast' }
    }
    const adapter = this.adapter(route.providerId)!
    const model = route.model || (provider?.protocol === 'anthropic' ? 'claude-sonnet-4-5' : 'deepseek-chat')
    await this.limiter.acquire(route.providerId)
    // Track whether any real token reached the audience: once text has streamed, a mock
    // fallback would append a second full answer under the same messageId. The character
    // count travels with the error so the caller can tell the user how far it got instead of
    // showing a bare failure after a visible partial answer.
    let emitted = false
    let emittedChars = 0
    const wrapped = {
      onText: (d: string) => {
        emitted = true
        emittedChars += String(d ?? '').length
        handlers.onText?.(d)
      },
      onReasoning: (d: string) => {
        emitted = true
        emittedChars += String(d ?? '').length
        handlers.onReasoning?.(d)
      },
    }
    try {
      const result = await adapter.stream({ ...req, model, provider: route.providerId }, wrapped, signal)
      return {
        ...result,
        engine: route.providerId,
        providerId: route.providerId,
        route: `chat.${req.tier}`,
        destination: provider?.base_url ?? undefined,
      }
    } catch (err: any) {
      // An aborted request (shutdown, cancel, timeout of the whole run) must not be "retried"
      // against the mock: that hides the abort, burns another step, and made a healthy
      // session look like a failed preparation.
      if (signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError' || /abort/i.test(String(err?.message ?? err))) throw err
      if (emitted) {
        // The audience already saw part of the answer, so replaying the same request would
        // duplicate text. Fail with enough detail for an explicit, user-initiated retry.
        throw Object.assign(
          new Error(
            `provider ${route.providerId} failed mid-stream after ${emittedChars} chars: ${String(err?.message ?? err).slice(0, 200)}`,
          ),
          {
            code: 'provider_midstream',
            retryable: false,
            partialChars: emittedChars,
            providerId: route.providerId,
            route: `chat.${req.tier}`,
          },
        )
      }
      const result = await this.mock.stream({ ...req, model: 'mock-fast' }, handlers, signal)
      return {
        ...result,
        providerId: 'mock',
        route: `chat.${req.tier}`,
        model: 'mock-fast',
        fallback: String(err?.message ?? err).slice(0, 300),
      }
    }
  }

  async probe(providerId: string) {
    const p = this.system.getProvider(providerId)
    if (!p) return { ok: false, error: 'provider not found' }
    if (p.protocol === 'mock') return { ok: true, latencyMs: 1, engine: 'mock' }
    const key = this.system.providerKey(providerId)
    if (!key) return { ok: false, error: 'no key configured' }
    const started = Date.now()
    try {
      const adapter = this.adapter(providerId)!
      const res = await adapter.stream(
        {
          agent: 'director',
          tier: 'fast',
          messages: [{ role: 'user', content: 'ping' }],
          model: (p as any).default_model ?? undefined,
          maxTokens: 8,
          meta: { profileId: '', runId: 'probe', step: 0, streamText: false },
        },
        {},
        AbortSignal.timeout(8000),
      )
      return { ok: true, latencyMs: Date.now() - started, sample: res.text.slice(0, 40) }
    } catch (e: any) {
      return { ok: false, latencyMs: Date.now() - started, error: String(e?.message ?? e).slice(0, 300) }
    }
  }
}
