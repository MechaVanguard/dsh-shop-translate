// lib/wire.mjs — the Typert wire contract for the `shopTranslate` namespace.
//
// Two invocations, both read-only from the session's point of view:
//   status()             — is a model route resolvable, and which one?
//   translate(request)   — translate protected segments, nothing else.
//
// The host `./typert` manifest and the hand-written client Remote
// contribution share the descriptor shape; the client copy lives in
// client/index.js and a test asserts the two never drift.

import { z } from 'zod'

const PACKAGE = 'dsh-shop-translate'

/** Remote namespace and service name. */
export const SERVICE = 'shopTranslate'

/** One string the model must leave untouched: a masked segment plus its slots. */
export const translateRequestSchema = z.object({
  /** Target language id (BCP 47 style, e.g. `zh`, `ja`, `de`). */
  targetLang: z.string().min(2).max(35),
  /** Segments already masked by the client; placeholders are `⟦n⟧`. */
  segments: z.array(z.string().min(1).max(4000)).min(1).max(200),
})

/** Result of `shopTranslate/translate`. */
export const translateResultSchema = z.object({
  /** One entry per input segment, in the same order. */
  translations: z.array(z.string()),
  /** Indexes the model could not translate safely; the client keeps the original. */
  failed: z.array(z.number().int().nonnegative()),
  /** Provider actually used, or null when no route resolved. */
  provider: z.string().nullable(),
  /** Model actually used, or null when no route resolved. */
  model: z.string().nullable(),
  /** Human-readable failure for the whole call, or null. */
  error: z.string().nullable(),
})

/** Result of `shopTranslate/status`. */
export const statusResultSchema = z.object({
  /** True when a provider/model route and the llm service are both available. */
  ready: z.boolean(),
  /** Configured target language, or an empty string to follow the UI locale. */
  targetLang: z.string(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** Why the service is not ready; null when ready. */
  reason: z.string().nullable(),
})

/** One cache record: the original shop text and its translation. */
export const cacheEntrySchema = z.object({
  /** Original English summary exactly as rendered. */
  source: z.string(),
  /** Chinese (target-language) translation. */
  translation: z.string(),
  /** Epoch milliseconds when the entry was written; 0 for migrated v1 data. */
  at: z.number().int().nonnegative(),
  /** True when the source was already Chinese / name-only and correctly left as-is. */
  unchanged: z.boolean().optional(),
  /** Failed repair attempts so far (capped by config.repairMaxAttempts). */
  attempts: z.number().int().nonnegative().optional(),
  /** ok | unchanged | skip | review — skip/review stop the automatic repair loop. */
  status: z.string().optional(),
  /** Model review conclusion once attempts are exhausted. */
  review: z.object({
    needsTranslation: z.boolean(),
    reason: z.string(),
    at: z.number().int().nonnegative(),
  }).optional(),
})

/** Result of `shopTranslate/cacheAll`: the whole md5 → entry snapshot. */
export const cacheAllResultSchema = z.object({
  version: z.number().int(),
  targetLang: z.string(),
  /** md5(original text) → { source, translation, at }. */
  entries: z.record(z.string(), cacheEntrySchema),
})

/** Request for `shopTranslate/cachePut`: new md5 → entry pairs. */
export const cachePutRequestSchema = z.object({
  entries: z.record(z.string(), cacheEntrySchema),
})

/** Result of `shopTranslate/cachePut`. */
export const cachePutResultSchema = z.object({
  /** How many entries the host accepted (merged into the cache file). */
  stored: z.number().int(),
})

const SOURCE_LOCATION = Object.freeze({ file: 'lib/wire.mjs', line: 1, column: 1 })

/**
 * A strict Typert codec: the gateway consumes `codec.create().parse(value)`.
 * @param {string} typeSymbol - Typert type symbol for this codec.
 * @param {import('zod').ZodTypeAny} schema - authoritative validator.
 * @returns {{ mode: 'strict', typeSymbol: string, create: () => import('zod').ZodTypeAny }} codec.
 */
function strictCodec(typeSymbol, schema) {
  return {
    mode: 'strict',
    typeSymbol,
    create: () => schema,
  }
}

/** `shopTranslate/status` descriptor (no parameters). */
export const STATUS_DESCRIPTOR = Object.freeze({
  id: `${PACKAGE}#${SERVICE}/status`,
  service: SERVICE,
  namespace: SERVICE,
  method: 'status',
  invocation: Object.freeze({ kind: 'direct' }),
  parameters: Object.freeze([]),
  result: Object.freeze(strictCodec(`${PACKAGE}/types#TranslateStatus`, statusResultSchema)),
  sourceLocation: SOURCE_LOCATION,
})

/** `shopTranslate/translate` descriptor (one request object). */
export const TRANSLATE_DESCRIPTOR = Object.freeze({
  id: `${PACKAGE}#${SERVICE}/translate`,
  service: SERVICE,
  namespace: SERVICE,
  method: 'translate',
  invocation: Object.freeze({ kind: 'direct' }),
  parameters: Object.freeze([
    Object.freeze({
      name: 'request',
      wire: 'request',
      source: 'json',
      codec: Object.freeze(strictCodec(`${PACKAGE}/types#TranslateRequest`, translateRequestSchema)),
    }),
  ]),
  result: Object.freeze(strictCodec(`${PACKAGE}/types#TranslateResult`, translateResultSchema)),
  sourceLocation: SOURCE_LOCATION,
})

/** `shopTranslate/cacheAll` descriptor (no parameters). */
export const CACHE_ALL_DESCRIPTOR = Object.freeze({
  id: `${PACKAGE}#${SERVICE}/cacheAll`,
  service: SERVICE,
  namespace: SERVICE,
  method: 'cacheAll',
  invocation: Object.freeze({ kind: 'direct' }),
  parameters: Object.freeze([]),
  result: Object.freeze(strictCodec(`${PACKAGE}/types#CacheAllResult`, cacheAllResultSchema)),
  sourceLocation: SOURCE_LOCATION,
})

/** `shopTranslate/cachePut` descriptor (one request object). */
export const CACHE_PUT_DESCRIPTOR = Object.freeze({
  id: `${PACKAGE}#${SERVICE}/cachePut`,
  service: SERVICE,
  namespace: SERVICE,
  method: 'cachePut',
  invocation: Object.freeze({ kind: 'direct' }),
  parameters: Object.freeze([
    Object.freeze({
      name: 'request',
      wire: 'request',
      source: 'json',
      codec: Object.freeze(strictCodec(`${PACKAGE}/types#CachePutRequest`, cachePutRequestSchema)),
    }),
  ]),
  result: Object.freeze(strictCodec(`${PACKAGE}/types#CachePutResult`, cachePutResultSchema)),
  sourceLocation: SOURCE_LOCATION,
})

/** Invocation list shared by the host manifest and the client contribution. */
export const INVOCATIONS = Object.freeze([STATUS_DESCRIPTOR, TRANSLATE_DESCRIPTOR, CACHE_ALL_DESCRIPTOR, CACHE_PUT_DESCRIPTOR])
