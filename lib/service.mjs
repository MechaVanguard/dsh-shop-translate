// lib/service.mjs — the `shopTranslate` Typert service.
//
// Two read-only methods:
//   status()           — which model route would be used, or why none is available.
//   translate(request) — masked segments in, translations out.
//
// The service never touches the session log, the workspace or the network
// beyond the caller's own model route. A failed call returns the masked
// originals plus the failed indexes; the client keeps the original text for
// those and shows the error in the toggle.

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { translateSegments } from './engine.mjs'
import { SERVICE, translateRequestSchema, cachePutRequestSchema } from './wire.mjs'
import { createCacheStore, needsRepair } from './cache-store.mjs'

/**
 * Session event snapshot across harness lines: `snapshotEvents()` on newer
 * hosts, the `.events` getter on older ones.
 * @param {object | null | undefined} session - live session.
 * @returns {readonly object[]} event snapshot.
 */
export function sessionEvents(session) {
  if (session === null || session === undefined) return []
  const probe = /** @type {{ snapshotEvents?: () => readonly object[], events?: readonly object[] }} */ (session)
  if (typeof probe.snapshotEvents === 'function') return probe.snapshotEvents()
  return probe.events ?? []
}

/**
 * Resolve the provider/model route: an explicit config pair wins, otherwise
 * the newest `request/header` among live sessions.
 * @param {object} options - resolution inputs.
 * @param {{ list?: () => object[] } | undefined} options.sessions - host sessions service.
 * @param {{ provider?: string, model?: string }} options.config - resolved plugin config.
 * @returns {{ provider: string, model: string, source: 'config' | 'session' } | undefined} route or undefined.
 */
export function latestRoute({ sessions, config }) {
  if (typeof config?.provider === 'string' && config.provider.length > 0 && typeof config?.model === 'string' && config.model.length > 0) {
    return { provider: config.provider, model: config.model, source: 'config' }
  }
  const list = typeof sessions?.list === 'function' ? sessions.list() : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const events = sessionEvents(list[index])
    for (let cursor = events.length - 1; cursor >= 0; cursor -= 1) {
      const event = events[cursor]
      if (event === null || typeof event !== 'object' || event.type !== 'request/header') continue
      const header = /** @type {{ data?: { header?: { config?: { provider?: unknown, model?: unknown } } } }} */ (event).data?.header
      const provider = header?.config?.provider
      const model = header?.config?.model
      if (typeof provider === 'string' && provider.length > 0 && typeof model === 'string' && model.length > 0) {
        return { provider, model, source: 'session' }
      }
    }
  }
  return undefined
}

/** A service-shaped plugin whose deps are resolved by `index.mjs`. */
export class TranslateService extends TypertRemoteService {
  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
   * @param {{ config: object, getLlm: () => any, sessions: object }} deps - resolved dependencies.
   */
  constructor(ctx, deps) {
    super(ctx, SERVICE)
    this._deps = deps
    const config = deps.config === null || deps.config === undefined ? {} : deps.config
    this._cache = createCacheStore(config.cacheFile)
    this._repairing = false
    if (config.repairEnabled !== false) {
      const every = Number.isInteger(config.repairIntervalMs) && config.repairIntervalMs > 0 ? config.repairIntervalMs : 600000
      this._repairTimer = setInterval(() => { this.repairCache().catch(() => {}) }, every)
      if (typeof this._repairTimer.unref === 'function') this._repairTimer.unref()
      this._repairKick = setTimeout(() => { this.repairCache().catch(() => {}) }, 90000)
      if (typeof this._repairKick.unref === 'function') this._repairKick.unref()
    }
  }

  /**
   * Report whether a translation can run right now.
   * @returns {Promise<{ ready: boolean, targetLang: string, provider: string | null, model: string | null, reason: string | null }>} status.
   */
  async status() {
    const config = this._deps.config
    const llm = this._deps.getLlm()
    if (llm === undefined || llm === null || typeof llm.stream !== 'function') {
      return { ready: false, targetLang: config.targetLang, provider: null, model: null, reason: 'the llm service is not mounted in this profile' }
    }
    const route = latestRoute({ sessions: this._deps.sessions, config })
    if (route === undefined) {
      return {
        ready: false,
        targetLang: config.targetLang,
        provider: null,
        model: null,
        reason: 'no model route: set provider/model in the plugin config, or send one message first so a session records a request route',
      }
    }
    return { ready: true, targetLang: config.targetLang, provider: route.provider, model: route.model, reason: null }
  }

  /**
   * Translate masked segments with the resolved route.
   * @param {{ targetLang?: string, segments: string[] }} request - masked segments.
   * @returns {Promise<{ translations: string[], failed: number[], provider: string | null, model: string | null, error: string | null }>} result.
   */
  async translate(request) {
    const parsed = translateRequestSchema.safeParse(request)
    if (!parsed.success) {
      return {
        translations: Array.isArray(request?.segments) ? request.segments.map((segment) => String(segment)) : [],
        failed: [],
        provider: null,
        model: null,
        error: `invalid request: ${parsed.error.issues.map((issue) => issue.path.join('.') + ' ' + issue.message).join('; ')}`,
      }
    }
    const input = parsed.data
    const config = this._deps.config
    const targetLang = input.targetLang || config.targetLang
    if (typeof targetLang !== 'string' || targetLang.length === 0) {
      return {
        translations: input.segments,
        failed: input.segments.map((_, index) => index),
        provider: null,
        model: null,
        error: 'no target language: pass targetLang or set it in the plugin config',
      }
    }
    const llm = this._deps.getLlm()
    const route = latestRoute({ sessions: this._deps.sessions, config })
    if (llm === undefined || llm === null || typeof llm.stream !== 'function' || route === undefined) {
      return {
        translations: input.segments,
        failed: input.segments.map((_, index) => index),
        provider: null,
        model: null,
        error: 'no model route available',
      }
    }
    const result = await translateSegments({
      llm,
      route,
      targetLang,
      segments: input.segments,
      glossary: config.glossary,
      maxSegments: config.maxSegments,
      maxChars: config.maxChars,
      timeoutMs: config.timeoutMs,
      // Precedence: explicit config, then the `'off'` default. The inherited
      // `request/header` contributes provider/model only (see `latestRoute`), so
      // it can never turn thinking back on, and neither can the provider default.
      reasoningEffort: config.reasoningEffort ?? 'off',
      retries: config.retries ?? 2,
      assembler: () => new BlockAssembler(),
    })
    return result
  }
  /**
   * Return the whole md5 → translation snapshot so the client can apply hits
   * without any model call.
   * @returns {Promise<{ version: number, targetLang: string, entries: Record<string, string> }>} snapshot.
   */
  async cacheAll() {
    return this._cache.all()
  }

  /**
   * Merge new md5 → translation pairs into the on-disk cache.
   * @param {{ entries: Record<string, string> }} request - new entries.
   * @returns {Promise<{ stored: number }>} how many entries the host accepted.
   */
  async cachePut(request) {
    const parsed = cachePutRequestSchema.safeParse(request)
    if (!parsed.success) return { stored: 0 }
    return { stored: this._cache.put(parsed.data.entries, this._deps.config.targetLang) }
  }
  /**
   * Ask the model one binary question about a stubborn record: does this
   * English text actually need translation at all? Used only after the retry
   * budget is exhausted. The answer is logged and stored on the entry.
   * @param {string} text - original English summary.
   * @param {string} targetLang - target language id.
   * @returns {Promise<{ needsTranslation: boolean, reason: string, at: number } | null>} conclusion, or null without a model route.
   */
  async reviewNeedsTranslation(text, targetLang) {
    const llm = this._deps.getLlm()
    const route = latestRoute({ sessions: this._deps.sessions, config: this._deps.config })
    if (llm === undefined || llm === null || typeof llm.stream !== 'function' || route === undefined) return null
    const system = [
      'You decide whether a piece of English text from a plugin marketplace needs translation into ' + targetLang + '.',
      'Answer with ONLY JSON: {"needsTranslation": true|false, "reason": "<short reason>"}',
      'needsTranslation=false only when: the text is already in ' + targetLang + ', it contains no prose (a bare product name, version, path, code), or it is a short name that should stay verbatim.',
      'No markdown, no extra text.',
    ].join('\n')
    const assembler = new BlockAssembler()
    try {
      for await (const chunk of llm.stream({
        provider: route.provider,
        model: route.model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: String(text) }] }],
        reasoningEffort: 'off',
      })) {
        if (chunk !== null && typeof chunk === 'object') assembler.push(chunk)
        if (chunk !== null && typeof chunk === 'object' && chunk.type === 'finish') break
      }
      const raw = assembler.blocks().filter((block) => block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('')
      const match = raw.match(/\{[\s\S]*\}/)
      if (!match) return { needsTranslation: true, reason: 'review answer was not JSON: ' + raw.slice(0, 160), at: Date.now() }
      const parsed = JSON.parse(match[0])
      const needs = parsed.needsTranslation === true || parsed.needs_translation === true
      return { needsTranslation: needs, reason: typeof parsed.reason === 'string' ? parsed.reason : '', at: Date.now() }
    } catch (error) {
      return { needsTranslation: true, reason: 'review failed: ' + (error instanceof Error ? error.message : String(error)), at: Date.now() }
    }
  }

  /** Append one review conclusion to ~/.dsh-shop-translate/review.log (JSONL). */
  logReview(record) {
    try {
      const file = join(dirname(this._cache.path), 'review.log')
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
    } catch { /* log is best-effort */ }
  }

  /**
   * Low-intensity background repair: read only the cache file, retry records
   * whose translation is missing or equals the English source, and merge the
   * improved translations back. After `repairMaxAttempts` failures the model is
   * asked once whether translation is even needed; that conclusion is logged and
   * the record stops being retried.
   * @returns {Promise<void>} resolves when this pass is done.
   */
  async repairCache() {
    if (this._repairing) return
    this._repairing = true
    try {
      const config = this._deps.config
      const targetLang = config.targetLang
      if (typeof targetLang !== 'string' || targetLang.length === 0) return
      const maxAttempts = Number.isInteger(config.repairMaxAttempts) && config.repairMaxAttempts > 0 ? config.repairMaxAttempts : 3
      const all = this._cache.all()
      const candidates = []
      for (const key of Object.keys(all.entries)) {
        const entry = all.entries[key]
        if (needsRepair(entry, targetLang, maxAttempts)) candidates.push({ key, entry })
      }
      if (candidates.length === 0) return
      const llm = this._deps.getLlm()
      const route = latestRoute({ sessions: this._deps.sessions, config })
      if (llm === undefined || llm === null || typeof llm.stream !== 'function' || route === undefined) return
      const batchSize = Number.isInteger(config.repairBatch) && config.repairBatch > 0 ? config.repairBatch : 4
      const slice = candidates.slice(0, batchSize)
      const segments = slice.map((candidate) => candidate.entry.source)
      const result = await translateSegments({
        llm,
        route,
        targetLang,
        segments,
        glossary: config.glossary,
        maxSegments: segments.length,
        maxChars: config.maxChars,
        timeoutMs: config.timeoutMs,
        reasoningEffort: config.reasoningEffort ?? 'off',
        retries: config.retries ?? 2,
        assembler: () => new BlockAssembler(),
      })
      const failed = new Set(result.failed || [])
      const entries = {}
      for (let index = 0; index < slice.length; index += 1) {
        const candidate = slice[index]
        const previous = candidate.entry
        const value = result.translations[index]
        const ok = !failed.has(index) && typeof value === 'string' && value.length > 0 && value !== candidate.entry.source
        if (ok) {
          entries[candidate.key] = { source: candidate.entry.source, translation: value, at: Date.now(), attempts: 0, status: 'ok', unchanged: false }
          continue
        }
        const attempts = (typeof previous.attempts === 'number' ? previous.attempts : 0) + 1
        if (attempts < maxAttempts) {
          entries[candidate.key] = { source: previous.source, translation: previous.translation || '', at: Date.now(), attempts }
          continue
        }
        const review = config.reviewEnabled === false ? null : await this.reviewNeedsTranslation(previous.source, targetLang)
        if (review !== null && review.needsTranslation === false) {
          entries[candidate.key] = { source: previous.source, translation: previous.source, at: Date.now(), attempts, status: 'skip', unchanged: true, review }
          this.logReview({ key: candidate.key, source: previous.source, action: 'skip', attempts, reason: review.reason, at: review.at })
        } else {
          entries[candidate.key] = { source: previous.source, translation: previous.translation || '', at: Date.now(), attempts, status: 'review', review: review || undefined }
          this.logReview({ key: candidate.key, source: previous.source, action: 'review', attempts, reason: review ? review.reason : 'review unavailable', at: Date.now() })
        }
      }
      if (Object.keys(entries).length > 0) this._cache.put(entries, targetLang)
    } finally {
      this._repairing = false
    }
  }
}