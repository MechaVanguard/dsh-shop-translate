# dsh-shop-translate

Translate the parts of DeepSeek Harness that are read-mostly and English-heavy:

- **plugin shop card summaries** (`summary` / `summaryExpanded` nodes only, `summaryZh` untouched);
- **built-in plugin inventory descriptions** in Settings → Built-in plugins (`cardDescription` nodes only; plugin names stay verbatim).

Display-only, deterministic selectors, md5 disk cache, and a low-intensity cache-file repair pass. No floating buttons; no DOM polling.

## Why it is quiet

- Only fixed, hashed CSS-module selectors are touched — never the chat composer, inputs, or arbitrary page text.
- The repair loop reads `~/.dsh-shop-translate/cache.json` (never the DOM): every 10 minutes it retries a few records whose translation is still missing, equal to the source, or in the wrong script.
- After `repairMaxAttempts` failures the model is asked one binary question — “does this English text even need translation?” — and the conclusion is written to `~/.dsh-shop-translate/review.log`; skipped records stop being retried.

## Any target language

`targetLang` accepts any BCP 47 id (`zh`, `en`, `ja`, `de`, …). The client only sends text whose script differs from the target script, so English→Chinese and Chinese→English both work; same-script text is left alone (recorded as `unchanged`).

## Configuration

```yaml
- id: dsh-shop-translate
  config:
    enabled: true
    targetLang: zh          # any BCP 47 id
    provider: ""            # provider + model must be set together; empty = follow the session route
    model: ""
    maxSegments: 12
    maxChars: 3000
    timeoutMs: 60000
    retries: 2
    cacheFile: ""           # empty = ~/.dsh-shop-translate/cache.json
    repairEnabled: true
    repairIntervalMs: 600000
    repairBatch: 4
    repairMaxAttempts: 3
    reviewEnabled: true
    reasoningEffort: off
    glossary: []
```

| provider + model | use |
| --- | --- |
| `""` + `""` | follow the newest session route (default) |
| `qr-local` + `qwen3:4b` | local Ollama, cheap and private |
| `qr-local` + `qwen3:14b` | local Ollama, steadier |
| `deepseek-official` + `deepseek-flash` | cloud |

## Cache (v2, source + translation)

```json
{
  "version": 2,
  "targetLang": "zh",
  "entries": {
    "<md5>": { "source": "English summary ...", "translation": "中文译文", "at": 1765000000000, "attempts": 0, "status": "ok" }
  }
}
```

- `md5(source)` is the key: a changed description gets a new key and is translated again on the next visible view; unchanged text hits the cache with zero model calls.
- v1 caches migrate automatically.
- Failed records carry `attempts` and end as `status: "skip"` (review decided no translation is needed) or `status: "review"` (needs translation but failed).

## Install (local development)

```powershell
# inside the profile directory
pnpm add link:./local-plugins/dsh-shop-translate
```

The package is registered as a profile bundle via `cordis.patch.yml`; the client half is served automatically.

## Publish

- package name `dsh-shop-translate`, `private: false`, `license: Apache-2.0`;
- `README.md` (Chinese) and `README.en.md` (English); locale dictionaries in `locale/`;
- `icon.svg` for the shop/inventory card;
- once published: `npm publish` then submit the bundle to the marketplace index.

## Limits

- card summaries and plugin-inventory descriptions only; other page text is untouched by design;
- summary/description nodes containing child elements are skipped to avoid breaking markup;
- the shop/inventory bundles are CSS modules; selectors match token suffixes (`*_summary`, `*_cardDescription`) so a hash-prefix rename still works.
