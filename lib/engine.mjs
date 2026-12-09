// lib/engine.mjs — the model-facing half of the translator: prompt, batching,
// parsing and placeholder verification. Deliberately free of cordis and DOM so
// it can be tested with a fake `llm.stream`.
//
// The client masks every protected span (code, paths, commands, identifiers,
// numbers, product names) into `⟦n⟧` before it sends a segment. This module
// treats those placeholders as the trust boundary: a translation that loses,
// renumbers or duplicates a placeholder is discarded and the segment keeps its
// original text. Nothing here writes to a session, a file or the network; the
// only side effect is the caller-provided model stream.

/** Placeholder token used by the client and verified here. */
export const PLACEHOLDER = /⟦(\d+)⟧/g

/** Product names the family never translates when they appear as words. */
export const DEFAULT_GLOSSARY = Object.freeze([
  'DeepSeek Harness',
  'DeepSeek',
  'Cordis',
  'npm',
  'pnpm',
  'GitHub',
  'Gitee',
  'GitCode',
  'Phocinae',
  'PerryLink',
  'DSH',
  'MCP',
  'JSON',
  'OTLP',
  'SQLite',
])

/**
 * Placeholder tokens of one string, sorted for multiset comparison.
 * @param {string} text - masked or translated text.
 * @returns {string[]} placeholder tokens in stable order.
 */
export function placeholdersOf(text) {
  return [...String(text).matchAll(PLACEHOLDER)].map((match) => match[0]).sort()
}

/**
 * True when both strings carry exactly the same placeholder multiset.
 * @param {string} input - masked source segment.
 * @param {string} output - model translation.
 * @returns {boolean} whether the translation is structurally safe to merge.
 */
export function placeholdersIntact(input, output) {
  const a = placeholdersOf(input)
  const b = placeholdersOf(normalizePlaceholders(output))
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false
  return true
}

/** Common placeholder variants models emit: spaced, full-width, wrapped. */
const PLACEHOLDER_VARIANTS = Object.freeze([
  [/⟦\s*(\d+)\s*⟧/g, '⟦$1⟧'],
  [/【\s*(\d+)\s*】/g, '⟦$1⟧'],
  [/〖\s*(\d+)\s*〗/g, '⟦$1⟧'],
  [/\[\s*⟦\s*(\d+)\s*⟧\s*\]/g, '⟦$1⟧'],
])

/**
 * Repair the placeholder spellings models drift into (`⟦ 3 ⟧`, `【3】`, `[⟦3⟧]`).
 * Only spacing/bracket variants are touched; the token numbers stay authoritative.
 * @param {string} text - model output.
 * @returns {string} text with canonical `⟦n⟧` tokens.
 */
export function normalizePlaceholders(text) {
  let out = String(text ?? '')
  for (const [pattern, replacement] of PLACEHOLDER_VARIANTS) out = out.replace(pattern, replacement)
  return out
}

/**
 * Build the strict translation system prompt.
 * @param {string} targetLang - target language id.
 * @param {readonly string[]} glossary - extra terms to keep verbatim.
 * @returns {string} system prompt.
 */
/**
 * True when a masked segment still carries English prose worth translating.
 * Already-Chinese text and name-only strings return false, so an unchanged
 * model answer for them is accepted instead of being retried forever.
 * @param {string} segment - masked source segment.
 * @returns {boolean} whether identity output should count as a failure.
 */
function needsTranslation(segment, targetLang) {
  const text = String(segment).replace(PLACEHOLDER, ' ').trim()
  if (text.length === 0) return false
  // Ratio over letters only: spaces, punctuation, digits and URLs used to drag
  // mixed Chinese descriptions below 0.3 and made them look like English.
  const clean = String(text).replace(/https?:\/\/\S+/gi, ' ')
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length
  const latin = (clean.match(/[A-Za-z]/g) || []).length
  const total = cjk + latin
  const sourceScript = total === 0 ? 'latin' : cjk / total > 0.15 ? 'cjk' : 'latin'
  const targetScript = /^(zh|ja|ko)/i.test(String(targetLang || '')) ? 'cjk' : 'latin'
  if (sourceScript === targetScript) return false
  const latinWords = text.match(/[A-Za-z]{2,}/g)
  if (Array.isArray(latinWords) && latinWords.length >= 2) return true
  return cjk >= 2
}
export function buildSystemPrompt(targetLang, glossary = []) {
  const terms = [...new Set([...DEFAULT_GLOSSARY, ...glossary].filter((term) => typeof term === 'string' && term.trim().length > 0))]
  return [
    `You translate visible text from a developer tool's web interface into ${targetLang}.`,
    'The user message is a JSON array of strings. Return ONLY a JSON array of strings with exactly the same length and order.',
    '',
    'Rules:',
    '1. Tokens like ⟦0⟧ or ⟦12⟧ are opaque placeholders. Reproduce every placeholder exactly once, unchanged, and keep it near the same words. Never add, drop, renumber, translate or reorder a placeholder.',
    '2. Never translate or alter: code, shell commands and flags, file paths, URLs, email addresses, package names, identifiers, environment variables, hashes, version numbers, plain numbers, or the protected terms below.',
    `3. Protected terms, keep verbatim: ${terms.join(', ')}.`,
    '4. Preserve leading and trailing whitespace, punctuation and markdown emphasis exactly.',
    `5. If a string is already in ${targetLang}, or contains no translatable prose, return it unchanged.`,
    '6. Output only the JSON array: no code fences, no commentary, no extra keys.',
  ].join('\n')
}

/**
 * Stricter prompt used when a segment is retried alone after a placeholder loss.
 * @param {string} targetLang - target language id.
 * @param {readonly string[]} glossary - extra terms to keep verbatim.
 * @returns {string} retry system prompt.
 */
export function buildRetrySystemPrompt(targetLang, glossary = []) {
  return [
    buildSystemPrompt(targetLang, glossary),
    '',
    'RETRY RULES:',
    'The input is not already in the target language: translate it. Never return an English input unchanged.',
    'A previous attempt changed or dropped a ⟦n⟧ token, so this call is stricter:',
    '- Copy each ⟦n⟧ token byte-for-byte; do not add spaces inside the brackets and do not convert the brackets.',
    '- If you cannot translate the string without altering a token, return the input string EXACTLY as it was.',
  ].join('\n')
}

/**
 * Split segments into batches bounded by count and total characters.
 * @param {readonly string[]} segments - masked segments.
 * @param {number} maxSegments - per-call segment cap.
 * @param {number} maxChars - per-call character cap.
 * @returns {Array<{ start: number, items: string[] }>} batches with their offsets.
 */
export function batchSegments(segments, maxSegments, maxChars) {
  const batches = []
  let start = 0
  let current = []
  let chars = 0
  const flush = () => {
    if (current.length > 0) batches.push({ start, items: current })
    start += current.length
    current = []
    chars = 0
  }
  for (const segment of segments) {
    const size = segment.length
    if (current.length > 0 && (current.length >= maxSegments || chars + size > maxChars)) flush()
    current.push(segment)
    chars += size
  }
  flush()
  return batches
}

/**
 * Pull the JSON array out of a model answer that may carry fences or prose.
 * @param {string} text - assembled model text.
 * @returns {unknown} parsed value, or undefined when no JSON array is present.
 */
export function parseArrayAnswer(text) {
  const raw = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  const first = raw.indexOf('[')
  const last = raw.lastIndexOf(']')
  if (first < 0 || last <= first) return undefined
  try {
    return JSON.parse(raw.slice(first, last + 1))
  } catch {
    return undefined
  }
}

/**
 * Read the assembled text blocks of a stream.
 * @param {{ blocks: () => Array<{ type: string, text?: string }> }} assembler - BlockAssembler.
 * @returns {string} concatenated text blocks.
 */
export function textOf(assembler) {
  return assembler.blocks().filter((block) => block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('')
}

/**
 * Translate one batch through the caller's model route.
 * @param {object} options - translation call options.
 * @param {{ stream: (request: object) => AsyncIterable<object> }} options.llm - the host llm service.
 * @param {{ provider: string, model: string }} options.route - resolved provider/model.
 * @param {string} options.targetLang - target language id.
 * @param {string} options.system - system prompt.
 * @param {string[]} options.items - masked segments.
 * @param {number} options.timeoutMs - per-call deadline.
 * @param {'off' | 'low' | 'high' | 'max'} [options.reasoningEffort] - thinking effort; `'off'` (default) disables thinking.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @param {() => { push: (chunk: object) => void, blocks: () => Array<{ type: string, text?: string }> }} [options.assembler] - per-batch assembler factory.
 * @returns {Promise<{ ok: boolean, values?: string[], error?: string }>} batch result.
 */
export async function translateBatch(options) {
  const { llm, route, targetLang, system, items, timeoutMs, reasoningEffort = 'off', signal, assembler } = options
  const bucket = assembler === undefined ? undefined : assembler()
  const controller = new AbortController()
  const forward = () => controller.abort()
  if (signal !== undefined) {
    if (signal.aborted) return { ok: false, error: 'cancelled' }
    signal.addEventListener('abort', forward, { once: true })
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    // DeepSeek routes default to thinking mode at effort `high`, and the provider
    // silently ignores `temperature` while thinking is on (the adapter still
    // sends it). A translation batch is a mechanical rewrite, so ask for no
    // reasoning: `'off'` reaches the wire as `thinking: { type: 'disabled' }` and
    // stops paying for chain-of-thought text that also eats into the per-call
    // deadline.
    const request = {
      provider: route.provider,
      model: route.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(items) }] }],
      reasoningEffort,
      signal: controller.signal,
    }
    let finish
    for await (const chunk of llm.stream(request)) {
      if (bucket !== undefined) bucket.push(chunk)
      if (chunk !== null && typeof chunk === 'object' && /** @type {{ type?: unknown }} */ (chunk).type === 'finish') {
        finish = chunk
        break
      }
    }
    if (timedOut) return { ok: false, error: `timeout after ${timeoutMs} ms` }
    if (finish === undefined) return { ok: false, error: 'stream ended without a finish chunk' }
    const reason = /** @type {{ reason?: { kind?: string, failure?: { message?: string, code?: string } } }} */ (finish).reason
    if (reason?.kind !== 'stop') {
      const detail = reason?.failure ?? {}
      return { ok: false, error: `model ended with ${String(reason?.kind)}: ${String(detail.message ?? detail.code ?? '')}` }
    }
    const text = bucket === undefined ? '' : textOf(bucket)
    const parsed = parseArrayAnswer(text)
    if (!Array.isArray(parsed) || parsed.length !== items.length) {
      return { ok: false, error: 'model answer is not a JSON array of the expected length' }
    }
    const values = []
    const failedIndexes = []
    for (let index = 0; index < items.length; index += 1) {
      const rawValue = parsed[index]
      const value = typeof rawValue === 'string' ? normalizePlaceholders(rawValue) : ''
      if (typeof rawValue !== 'string' || !placeholdersIntact(items[index], value)) {
        failedIndexes.push(index)
        values.push('')
        continue
      }
      // An English shop summary echoed back unchanged is a refusal, not a
      // translation: retry it instead of applying the identity. But when the
      // segment is already Chinese or has no real English prose (product names
      // only), an unchanged answer is correct and accepted.
      if (value === String(items[index]) && needsTranslation(items[index], targetLang)) {
        failedIndexes.push(index)
        values.push('')
        continue
      }
      values.push(value)
    }
    if (failedIndexes.length > 0) {
      return { ok: false, values, failedIndexes, error: `segment ${failedIndexes[0]} lost or changed a placeholder` }
    }
    return { ok: true, values }
  } catch (error) {
    if (timedOut) return { ok: false, error: `timeout after ${timeoutMs} ms` }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
    if (signal !== undefined) signal.removeEventListener('abort', forward)
  }
}

/**
 * Translate every segment, batch by batch, keeping originals for failed ones.
 * @param {object} options - whole-call options (route, llm, target, bounds).
 * @param {{ stream: Function }} options.llm - host llm service.
 * @param {{ provider: string, model: string }} options.route - resolved route.
 * @param {string} options.targetLang - target language id.
 * @param {readonly string[]} options.segments - masked segments.
 * @param {readonly string[]} [options.glossary] - extra protected terms.
 * @param {number} [options.maxSegments] - per-call segment cap.
 * @param {number} [options.maxChars] - per-call character cap.
 * @param {number} [options.timeoutMs] - per-call deadline.
 * @param {'off' | 'low' | 'high' | 'max'} [options.reasoningEffort] - thinking effort; `'off'` (default) disables thinking.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @param {() => { push: (chunk: object) => void, blocks: () => Array<{ type: string, text?: string }> }} [options.assembler] - per-batch assembler factory.
 * @returns {Promise<{ translations: string[], failed: number[], provider: string, model: string, error: string | null }>} result.
 */
export async function translateSegments(options) {
  const {
    llm, route, targetLang, segments,
    glossary = [], maxSegments = 40, maxChars = 6000, timeoutMs = 60000, signal,
    reasoningEffort = 'off',
    assembler,
    retries = 2,
    maxRetryCalls = 40,
  } = options
  const system = buildSystemPrompt(targetLang, glossary)
  const retrySystem = buildRetrySystemPrompt(targetLang, glossary)
  const translations = segments.slice()
  const failed = new Set()
  let error = null
  let retryCalls = 0

  const attempt = async (items, start, systemPrompt) => {
    const result = await translateBatch({
      llm, route, targetLang, system: systemPrompt, items, timeoutMs, reasoningEffort, signal, assembler,
    })
    if (Array.isArray(result.values)) {
      for (let index = 0; index < items.length; index += 1) {
        const value = result.values[index]
        if (typeof value === 'string' && value.length > 0 && placeholdersIntact(items[index], value)) {
          translations[start + index] = value
        }
      }
    }
    return result
  }

  const batches = batchSegments(segments, maxSegments, maxChars)
  for (const batch of batches) {
    const result = await attempt(batch.items, batch.start, system)
    if (result.ok) continue
    if (typeof result.error === 'string') error = result.error
    const pending = Array.isArray(result.failedIndexes) ? result.failedIndexes : batch.items.map((_, index) => index)
    for (const localIndex of pending) {
      const absolute = batch.start + localIndex
      if (translations[absolute] !== segments[absolute]) continue
      let done = false
      for (let attemptNo = 0; attemptNo < retries && retryCalls < maxRetryCalls; attemptNo += 1) {
        retryCalls += 1
        const single = await attempt([segments[absolute]], absolute, retrySystem)
        if (single.ok) { done = true; break }
        if (typeof single.error === 'string') error = single.error
      }
      if (!done) failed.add(absolute)
    }
  }

  const failedList = [...failed].sort((a, b) => a - b)
  return {
    translations,
    failed: failedList,
    provider: route.provider,
    model: route.model,
    error: failedList.length > 0 ? (error ?? 'translation failed') : null,
  }
}
