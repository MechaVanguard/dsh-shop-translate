// lib/cache-store.mjs — md5 → {source, translation} disk cache for the shop plugin.
//
// v2 keeps the original English text next to its translation so a background
// sweep can tell "translated" from "echoed back unchanged" without re-reading
// the DOM, and so stale entries can be audited offline. v1 caches (plain
// md5 → string) are migrated on load.
//
// Writes are atomic (tmp + rename) and debounced; the file stays in the user's
// home directory and is plain UTF-8 JSON.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

const VERSION = 2

/**
 * Resolve the cache file path, creating the directory lazily on first write.
 * @param {string} [configured] - explicit path from plugin config.
 * @returns {string} absolute cache file path.
 */
export function defaultCacheFile(configured) {
  if (typeof configured === 'string' && configured.trim().length > 0) return configured.trim()
  return join(homedir(), '.dsh-shop-translate', 'cache.json')
}

/** @param {unknown} value - one raw entry. */
function normalizeEntry(value) {
  if (typeof value === 'string') return { source: '', translation: value, at: 0 }
  if (value !== null && typeof value === 'object') {
    const source = typeof value.source === 'string' ? value.source : ''
    const translation = typeof value.translation === 'string' ? value.translation : ''
    const at = typeof value.at === 'number' && Number.isFinite(value.at) ? value.at : 0
    const unchanged = value.unchanged === true
    const attempts = typeof value.attempts === 'number' && Number.isFinite(value.attempts) && value.attempts > 0 ? Math.floor(value.attempts) : 0
    const status = typeof value.status === 'string' ? value.status : undefined
    const review = value.review !== null && typeof value.review === 'object' && typeof value.review.needsTranslation === 'boolean' && typeof value.review.reason === 'string' && typeof value.review.at === 'number'
      ? { needsTranslation: value.review.needsTranslation, reason: value.review.reason, at: value.review.at }
      : undefined
    if (translation.length > 0 || attempts > 0 || status !== undefined || review !== undefined) {
      return { source, translation, at, unchanged, attempts, status, review }
    }
  }
  return null
}

/**
 * Create a lazily-loaded, debounced cache store.
 * @param {string} [configured] - explicit cache file path.
 * @returns {{ all: () => { version: number, targetLang: string, entries: Record<string, {source: string, translation: string, at: number}> }, put: (entries: Record<string, unknown>, targetLang?: string) => number, path: string }} store.
 */
/**
 * True when a cache record still looks untranslated and is worth repairing.
 * Only the cache file is consulted — never the shop DOM.
 * @param {{ source?: string, translation?: string }} entry - one cache record.
 * @param {string} targetLang - target language id.
 * @returns {boolean} whether the host repair pass should retry it.
 */
export function needsRepair(entry, targetLang, maxAttempts = 3) {
  if (entry === null || typeof entry !== 'object') return false
  if (entry.unchanged === true) return false
  if (entry.status === 'skip' || entry.status === 'review') return false
  const attempts = typeof entry.attempts === 'number' && Number.isFinite(entry.attempts) ? entry.attempts : 0
  if (attempts >= maxAttempts) return false
  const source = typeof entry.source === 'string' ? entry.source : ''
  const translation = typeof entry.translation === 'string' ? entry.translation : ''
  if (source.trim().length === 0) return false
  // Skip records that are already in the target script: English→English or
  // Chinese→Chinese is not a failure, regardless of translation equality.
  // Measure the ratio over letters only, so URLs and product names in mixed
  // Chinese descriptions do not make them look Latin.
  const cleanSource = String(source).replace(/https?:\/\/\S+/gi, ' ')
  const cjk = (cleanSource.match(/[\u4e00-\u9fff]/g) || []).length
  const latin = (cleanSource.match(/[A-Za-z]/g) || []).length
  const total = cjk + latin
  const sourceScript = total === 0 ? 'latin' : cjk / total > 0.15 ? 'cjk' : 'latin'
  const targetScript = /^(zh|ja|ko)/i.test(String(targetLang || '')) ? 'cjk' : 'latin'
  if (sourceScript === targetScript) return false
  if (translation.trim().length === 0) return true
  if (translation === source) return true
  const lang = typeof targetLang === 'string' ? targetLang.toLowerCase() : ''
  if (lang.startsWith('zh') && !/[\u4e00-\u9fff]/.test(translation) && /[A-Za-z]/.test(source)) return true
  return false
}
export function createCacheStore(configured) {
  const file = defaultCacheFile(configured)
  let state = null
  let timer = null
  let dirty = false

  function load() {
    if (state !== null) return state
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object' && parsed.entries !== null && typeof parsed.entries === 'object') {
        const entries = {}
        for (const key of Object.keys(parsed.entries)) {
          const entry = normalizeEntry(parsed.entries[key])
          if (entry !== null) entries[key] = entry
        }
        state = { version: VERSION, targetLang: typeof parsed.targetLang === 'string' ? parsed.targetLang : '', entries }
        return state
      }
    } catch { /* missing or unreadable: start empty */ }
    state = { version: VERSION, targetLang: '', entries: {} }
    return state
  }

  function flush() {
    timer = null
    if (!dirty || state === null) return
    dirty = false
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = file + '.tmp'
      writeFileSync(tmp, JSON.stringify(state), 'utf8')
      renameSync(tmp, file)
    } catch { /* cache is best-effort */ }
  }

  function schedule() {
    dirty = true
    if (timer !== null) return
    timer = setTimeout(flush, 800)
    if (typeof timer.unref === 'function') timer.unref()
  }

  return {
    path: file,
    all() {
      const current = load()
      return { version: VERSION, targetLang: current.targetLang, entries: { ...current.entries } }
    },
    put(entries, targetLang) {
      const current = load()
      let stored = 0
      if (targetLang && typeof targetLang === 'string') current.targetLang = targetLang
      for (const key of Object.keys(entries)) {
        if (typeof key !== 'string' || key.length === 0) continue
        const raw = entries[key]
        const entry = normalizeEntry(raw)
        if (entry === null) continue
        const previous = current.entries[key]
        if (previous && previous.translation === entry.translation && previous.source === entry.source) continue
        current.entries[key] = entry
        stored += 1
      }
      if (stored > 0) schedule()
      return stored
    },
  }
}
