// client/index.js — dsh-shop-translate browser half.
//
// Scope is deliberately narrow: only the text of visible plugin-shop card
// summaries (the hashed `.summary` / `.summaryExpanded` classes used by the
// shop bundle). Everything else on the page is left alone.
//
// Display-only: originals stay in memory, translations are cached in
// localStorage by content hash. No session, no workspace, no other plugin.
window.__ModuleLoader__.load({
  id: 'dsh-shop-translate',
  factory: function () {
    var module = { exports: {} }
    var exports = module.exports

    // ------------------------------------------------------------------
    // Wire contract (must match lib/wire.mjs).
    // ------------------------------------------------------------------
    var PACKAGE = 'dsh-shop-translate'
    var SERVICE = 'shopTranslate'
    var SOURCE_LOCATION = Object.freeze({ file: 'lib/wire.mjs', line: 1, column: 1 })

    function strictCodec(typeSymbol, parse) {
      return Object.freeze({
        mode: 'strict',
        typeSymbol: typeSymbol,
        create: function () { return { parse: parse } },
      })
    }
    function assertObject(value, field) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('dsh-shop-translate: unexpected ' + field + ' value')
      }
      return value
    }
    function parseStatus(value) {
      var v = assertObject(value, 'status')
      if (typeof v.ready !== 'boolean') throw new Error('status.ready')
      if (typeof v.targetLang !== 'string') throw new Error('status.targetLang')
      if (v.provider !== null && typeof v.provider !== 'string') throw new Error('status.provider')
      if (v.model !== null && typeof v.model !== 'string') throw new Error('status.model')
      if (v.reason !== null && typeof v.reason !== 'string') throw new Error('status.reason')
      return v
    }
    function parseTranslateRequest(value) {
      var v = assertObject(value, 'translateRequest')
      if (typeof v.targetLang !== 'string') throw new Error('translateRequest.targetLang')
      if (!Array.isArray(v.segments)) throw new Error('translateRequest.segments')
      for (var i = 0; i < v.segments.length; i += 1) {
        if (typeof v.segments[i] !== 'string') throw new Error('translateRequest.segments[' + i + ']')
      }
      return v
    }
    function parseTranslateResult(value) {
      var v = assertObject(value, 'translateResult')
      if (!Array.isArray(v.translations)) throw new Error('translateResult.translations')
      if (!Array.isArray(v.failed)) throw new Error('translateResult.failed')
      for (var i = 0; i < v.translations.length; i += 1) {
        if (typeof v.translations[i] !== 'string') throw new Error('translateResult.translations[' + i + ']')
      }
      return v
    }

    var STATUS_DESCRIPTOR = Object.freeze({
      id: PACKAGE + '#' + SERVICE + '/status',
      service: SERVICE,
      namespace: SERVICE,
      method: 'status',
      invocation: Object.freeze({ kind: 'direct' }),
      parameters: Object.freeze([]),
      result: strictCodec(PACKAGE + '/types#ShopStatus', parseStatus),
      sourceLocation: SOURCE_LOCATION,
    })
    var TRANSLATE_DESCRIPTOR = Object.freeze({
      id: PACKAGE + '#' + SERVICE + '/translate',
      service: SERVICE,
      namespace: SERVICE,
      method: 'translate',
      invocation: Object.freeze({ kind: 'direct' }),
      parameters: Object.freeze([Object.freeze({
        name: 'request',
        wire: 'request',
        source: 'json',
        codec: strictCodec(PACKAGE + '/types#TranslateRequest', parseTranslateRequest),
      })]),
      result: strictCodec(PACKAGE + '/types#TranslateResult', parseTranslateResult),
      sourceLocation: SOURCE_LOCATION,
    })
    function parseCacheAll(value) {
      var v = assertObject(value, 'cacheAll')
      if (typeof v.version !== 'number') throw new Error('cacheAll.version')
      if (typeof v.targetLang !== 'string') throw new Error('cacheAll.targetLang')
      var entries = assertObject(v.entries, 'cacheAll.entries')
      return { version: v.version, targetLang: v.targetLang, entries: entries }
    }
    function parseCachePutRequest(value) {
      var v = assertObject(value, 'cachePutRequest')
      return { entries: assertObject(v.entries, 'cachePutRequest.entries') }
    }
    function parseCachePutResult(value) {
      var v = assertObject(value, 'cachePutResult')
      if (typeof v.stored !== 'number') throw new Error('cachePutResult.stored')
      return v
    }
    var CACHE_ALL_DESCRIPTOR = Object.freeze({
      id: PACKAGE + '#' + SERVICE + '/cacheAll',
      service: SERVICE,
      namespace: SERVICE,
      method: 'cacheAll',
      invocation: Object.freeze({ kind: 'direct' }),
      parameters: Object.freeze([]),
      result: strictCodec(PACKAGE + '/types#CacheAllResult', parseCacheAll),
      sourceLocation: SOURCE_LOCATION,
    })
    var CACHE_PUT_DESCRIPTOR = Object.freeze({
      id: PACKAGE + '#' + SERVICE + '/cachePut',
      service: SERVICE,
      namespace: SERVICE,
      method: 'cachePut',
      invocation: Object.freeze({ kind: 'direct' }),
      parameters: Object.freeze([Object.freeze({
        name: 'request',
        wire: 'request',
        source: 'json',
        codec: strictCodec(PACKAGE + '/types#CachePutRequest', parseCachePutRequest),
      })]),
      result: strictCodec(PACKAGE + '/types#CachePutResult', parseCachePutResult),
      sourceLocation: SOURCE_LOCATION,
    })
    var INVOCATIONS = Object.freeze([STATUS_DESCRIPTOR, TRANSLATE_DESCRIPTOR, CACHE_ALL_DESCRIPTOR, CACHE_PUT_DESCRIPTOR])

    // ------------------------------------------------------------------
    // Cache (text only, hashed keys; localStorage is best-effort).
    // ------------------------------------------------------------------
    var CACHE_KEY = 'dsh-shop-translate:cache:v2-md5'
    var CACHE_LIMIT = 4000
    var cache = loadCache()
    // Own-output guard shared by the module-level selector helpers.
    var applied = new WeakMap()
    function entryTranslation(entry) {
      return entry !== null && typeof entry === 'object' && typeof entry.translation === 'string' ? entry.translation : ''
    }

    function loadCache() {
      try {
        var raw = window.localStorage.getItem(CACHE_KEY)
        if (!raw) return {}
        var parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch (e) { return {} }
    }
    function saveCache() {
      try {
        var keys = Object.keys(cache)
        if (keys.length > CACHE_LIMIT) {
          var drop = keys.slice(0, keys.length - CACHE_LIMIT)
          for (var i = 0; i < drop.length; i += 1) delete cache[drop[i]]
        }
        window.localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
      } catch (e) { /* cache is best-effort */ }
    }
    // md5(UTF-8 text) -> 32 hex chars. Synchronous and dependency-free.
    function md5Text(text) {
      var bytes = new TextEncoder().encode(String(text))
      var len = bytes.length
      var padded = new Uint8Array((((len + 8) >>> 6) + 1) * 64)
      padded.set(bytes)
      padded[len] = 0x80
      var bit = len * 8
      var bitLo = bit % 4294967296
      var bitHi = Math.floor(bit / 4294967296)
      for (var pad = 0; pad < 8; pad += 1) {
        var word = pad < 4 ? bitLo : bitHi
        padded[padded.length - 8 + pad] = (word >>> (8 * (pad % 4))) & 0xff
      }
      var A = 0x67452301
      var B = 0xefcdab89 | 0
      var C = 0x98badcfe | 0
      var D = 0x10325476
      var S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21]
      var K = new Int32Array(64)
      for (var kk = 0; kk < 64; kk += 1) K[kk] = Math.floor(Math.abs(Math.sin(kk + 1)) * 4294967296) | 0
      function rol(x, s) { return ((x << s) | (x >>> (32 - s))) | 0 }
      for (var off = 0; off < padded.length; off += 64) {
        var M = new Int32Array(16)
        for (var mm = 0; mm < 16; mm += 1) {
          M[mm] = padded[off + mm * 4] | (padded[off + mm * 4 + 1] << 8) | (padded[off + mm * 4 + 2] << 16) | (padded[off + mm * 4 + 3] << 24)
        }
        var AA = A, BB = B, CC = C, DD = D
        for (var i = 0; i < 64; i += 1) {
          var F, g
          if (i < 16) { F = (B & C) | (~B & D); g = i }
          else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16 }
          else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16 }
          else { F = C ^ (B | ~D); g = (7 * i) % 16 }
          var tmp = D
          D = C
          C = B
          B = (B + rol((A + F + K[i] + M[g]) | 0, S[i])) | 0
          A = tmp
        }
        A = (A + AA) | 0
        B = (B + BB) | 0
        C = (C + CC) | 0
        D = (D + DD) | 0
      }
      function hex(v) {
        var out = ''
        for (var n = 0; n < 4; n += 1) out += ('00' + ((v >>> (n * 8)) & 0xff).toString(16)).slice(-2)
        return out
      }
      return hex(A) + hex(B) + hex(C) + hex(D)
    }
    function hashText(text) { return md5Text(text) }

    // ------------------------------------------------------------------
    // Shop selectors: hashed CSS-module class tokens from the shop bundle.
    // A token like `sb8fbc8_summary` ends with `summary`; `s10baf0_summaryExpanded`
    // ends with `summaryExpanded`. Anything with `summaryZh` is the shop's own
    // Chinese summary and is left untouched.
    // ------------------------------------------------------------------
    function hasSummaryToken(el) {
      var className = el.getAttribute('class')
      if (!className || className.indexOf('summary') < 0) return false
      if (className.indexOf('summaryZh') >= 0) return false
      var tokens = className.split(/\s+/)
      for (var i = 0; i < tokens.length; i += 1) {
        var token = tokens[i]
        if (token === 'summary' || token === 'summaryExpanded') return true
        if (token.length > 8 && (token.slice(-7) === 'summary' || token.slice(-15) === 'summaryExpanded')) return true
      }
      return false
    }
    // Script detection must ignore spaces, punctuation, digits and URLs.
    // The old cjk/len ratio misread mixed Chinese descriptions containing
    // product names and links (e.g. "OpenRouter 的 agent 工具。在此加入社区：https://…")
    // as Latin, so they were translated into another Chinese variant, and the
    // MutationObserver then re-read that variant and translated it again.
    function scriptOf(text) {
      var clean = String(text).replace(/https?:\/\/\S+/gi, ' ')
      var cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length
      var latin = (clean.match(/[A-Za-z]/g) || []).length
      var total = cjk + latin
      if (total === 0) return 'latin'
      return cjk / total > 0.15 ? 'cjk' : 'latin'
    }
    function targetScriptOf(lang) { return /^(zh|ja|ko)/i.test(String(lang || '')) ? 'cjk' : 'latin' }
    function hasProse(text) {
      var latinWords = text.match(/[A-Za-z]{2,}/g)
      if (Array.isArray(latinWords) && latinWords.length >= 2) return true
      var cjkChars = text.match(/[\u4e00-\u9fff]/g)
      return Array.isArray(cjkChars) && cjkChars.length >= 2
    }
    function wantsTranslation(text, targetLang) {
      if (text.length < 6) return false
      if (scriptOf(text) === targetScriptOf(targetLang)) return false
      return hasProse(text)
    }
    function looksLikeTargetLanguage(text, targetLang) {
      if (targetScriptOf(targetLang) !== 'cjk') return false
      var clean = String(text).replace(/https?:\/\/\S+/gi, ' ')
      var cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length
      var latin = (clean.match(/[A-Za-z]/g) || []).length
      var total = cjk + latin
      return cjk >= 3 && total > 0 && cjk / total > 0.15
    }
    function isDescriptionToken(el) {
      var className = el.getAttribute('class')
      if (!className || (className.indexOf('cardDescription') < 0 && className.indexOf('cardDesc') < 0)) return false
      var tokens = className.split(/\s+/)
      for (var i = 0; i < tokens.length; i += 1) {
        if (tokens[i].length > 15 && tokens[i].slice(-15) === 'cardDescription') return true
        if (tokens[i].length > 8 && tokens[i].slice(-8) === 'cardDesc') return true
      }
      return false
    }
    function shopPagePresent() {
      return document.querySelector('[class*="shelfBody"]') !== null || document.querySelector('[class*="pageTitle"]') !== null
    }
    function pluginPagePresent() {
      return document.querySelector('[data-plugin-entry]') !== null || document.querySelector('span[class*="cardDesc"]') !== null
    }
    function pushTarget(result, el, targetLang) {
      if (el.children.length > 0) return
      if (el.closest('input, textarea, [contenteditable], [role="textbox"], input[type="search"]')) return
      var text = (el.textContent || '').trim()
      if (looksLikeTargetLanguage(text, targetLang)) return
      if (applied.get(el) === text) return
      if (!wantsTranslation(text, targetLang)) return
      result.push({ el: el, text: text })
    }
    function collectTargets(targetLang) {
      var result = []
      if (shopPagePresent()) {
        var nodes = document.querySelectorAll('[class*="summary"]')
        for (var i = 0; i < nodes.length; i += 1) {
          var el = nodes[i]
          if (!hasSummaryToken(el)) continue
          if (el.closest('[class*="summaryZh"]')) continue
          pushTarget(result, el, targetLang)
        }
      }
      if (pluginPagePresent()) {
        var descriptions = document.querySelectorAll('span[class*="cardDescription"], span[class*="cardDesc"]')
        for (var d = 0; d < descriptions.length; d += 1) {
          if (!isDescriptionToken(descriptions[d])) continue
          pushTarget(result, descriptions[d], targetLang)
        }
      }
      return result
    }
    var name = 'dsh-shop-translate-client'
    var inject = ['remote']

    async function apply(ctx) {
      await ctx.remote.$mount({ package: PACKAGE, descriptors: INVOCATIONS })
      ctx.inject(['remote.shopTranslate'], function (scope) {
        function unwrap(result) {
          if (result !== null && typeof result === 'object' && result.ok === true) return result.value
          var error = result && result.error ? result.error : { code: 'remote', message: 'remote call failed' }
          throw new Error((error.code ? error.code + ': ' : '') + (error.message || 'remote call failed'))
        }
        var api = {
          status: function () { return Promise.resolve(scope.remote.shopTranslate.status()).then(unwrap) },
          translate: function (targetLang, segments) {
            return Promise.resolve(scope.remote.shopTranslate.translate({ targetLang: targetLang, segments: segments })).then(unwrap)
          },
          cacheAll: function () { return Promise.resolve(scope.remote.shopTranslate.cacheAll()).then(unwrap) },
          cachePut: function (entries) { return Promise.resolve(scope.remote.shopTranslate.cachePut({ entries: entries })).then(unwrap) },
        }

        var state = { enabled: false, working: false, error: null }
        var startInFlight = false
        var generation = 0
        var observer = null
        var timer = null
        var retryTimer = null
        var targetLang = 'zh'
        var originals = new Map()
        function report() {
          if (state.error) {
            try { console.warn('[dsh-shop-translate]', state.error) } catch (e) {}
          }
        }
        function applyText(el, value) {
          if (!originals.has(el)) originals.set(el, el.textContent)
          if (el.textContent !== value) el.textContent = value
          // Remember our own output: the observer fires on this write, and a
          // later scan must not treat the translated text as a new source.
          applied.set(el, value)
        }
        function restoreAll() {
          originals.forEach(function (original, el) {
            if (el && el.isConnected) el.textContent = original
          })
          originals.clear()
          applied = new WeakMap()
        }

        async function translatePending(pending) {
          state.working = true
          state.error = null
          report()
          var chunkSize = 8
          var newEntries = {}
          for (var start = 0; start < pending.length; start += chunkSize) {
            if (generation !== state.generationRef) return
            var chunk = pending.slice(start, start + chunkSize)
            var segments = chunk.map(function (item) { return item.text })
            var result
            try {
              result = await api.translate(targetLang, segments)
            } catch (error) {
              state.error = error instanceof Error ? error.message : String(error)
              break
            }
            var translations = result.translations || []
            var failed = Array.isArray(result.failed) ? result.failed : []
            var failedSet = {}
            for (var f = 0; f < failed.length; f += 1) failedSet[failed[f]] = true
            for (var index = 0; index < chunk.length; index += 1) {
              if (failedSet[index]) continue
              var value = translations[index]
              if (typeof value !== 'string' || value.length === 0) continue
              if (value === chunk[index].text) {
                var ukey = hashText(chunk[index].text)
                var uentry = { source: chunk[index].text, translation: value, at: Date.now(), unchanged: true }
                cache[ukey] = uentry
                newEntries[ukey] = uentry
                continue
              }
              var key = hashText(chunk[index].text)
              var entry = { source: chunk[index].text, translation: value, at: Date.now() }
              cache[key] = entry
              newEntries[key] = entry
              applyText(chunk[index].el, value)
            }
            if (typeof result.error === 'string' && result.error.length > 0) state.error = result.error
          }
          if (Object.keys(newEntries).length > 0) {
            try { await api.cachePut(newEntries) } catch (e) { /* disk cache is optional */ }
          }
          saveCache()
          state.working = false
          report()
        }

        async function scan() {
          if (!state.enabled) return
          var targets = collectTargets(targetLang)
          var pending = []
          for (var i = 0; i < targets.length; i += 1) {
            var key = hashText(targets[i].text)
            var translated = entryTranslation(cache[key])
            if (translated.length > 0) applyText(targets[i].el, translated)
            else pending.push(targets[i])
          }
          if (pending.length === 0) return
          await translatePending(pending)
        }

        function schedule() {
          if (!state.enabled) return
          if (timer !== null) clearTimeout(timer)
          timer = setTimeout(function () {
            timer = null
            scan().catch(function (error) {
              state.error = error instanceof Error ? error.message : String(error)
              state.working = false
              report()
            })
          }, 500)
        }

        function startObserver() {
          if (observer !== null || typeof MutationObserver === 'undefined') return
          observer = new MutationObserver(function () { schedule() })
          observer.observe(document.body, { childList: true, subtree: true, characterData: true })
        }
        function stopObserver() {
          if (observer !== null) observer.disconnect()
          observer = null
          if (timer !== null) clearTimeout(timer)
          timer = null
        }


        async function start() {
          if (state.enabled || startInFlight) return
          startInFlight = true
          state.generationRef = (state.generationRef || 0) + 1
          generation = state.generationRef
          function scheduleRetry() {
            if (retryTimer !== null || state.enabled) return
            retryTimer = setTimeout(function () {
              retryTimer = null
              if (!state.enabled) attempt()
            }, 1500)
          }
          async function attempt() {
            var status
            try {
              status = await api.status()
            } catch (error) {
              state.error = error instanceof Error ? error.message : String(error)
              scheduleRetry()
              return
            }
            if (!status.ready) {
              state.error = status.reason || 'no model route'
              scheduleRetry()
              return
            }
            targetLang = status.targetLang && status.targetLang.length >= 2 ? status.targetLang : 'zh'
            state.enabled = true
            state.error = null
            startInFlight = false
            try {
              var snapshot = await api.cacheAll()
              if (snapshot && snapshot.entries) {
                var snapshotKeys = Object.keys(snapshot.entries)
                for (var sk = 0; sk < snapshotKeys.length; sk += 1) {
                  var snapKey = snapshotKeys[sk]
                  var snapEntry = snapshot.entries[snapKey]
                  if (snapEntry !== null && typeof snapEntry === 'object' && entryTranslation(snapEntry).length > 0) cache[snapKey] = { source: snapEntry.source, translation: snapEntry.translation, at: snapEntry.at, unchanged: snapEntry.unchanged === true }
                }
              }
            } catch (e) { /* disk cache is optional */ }
            startObserver()
            scan().catch(function (error) {
              state.error = error instanceof Error ? error.message : String(error)
              report()
            })
          }
          await attempt()
        }        function stop() {
          state.enabled = false
          startInFlight = false
          state.generationRef = (state.generationRef || 0) + 1
          if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null }
          stopObserver()
          restoreAll()
          state.working = false
          report()
        }
        function toggle() {
          if (state.enabled) stop()
          else start()
        }

        scope.effect(function () {
          return function () {
            if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null }
            stopObserver()
            restoreAll()
          }
        }, 'dsh-shop-translate: control')

        report()
        // Auto-start: the plugin exists to remove English shop summaries.
        start()
      })
    }

    exports.name = name
    exports.inject = inject
    exports.apply = apply
    return module.exports
  },
})
