# dsh-shop-translate

翻译 DeepSeek Harness 里**两类确定性区域**：插件商店卡片摘要、以及「设置 → 内置插件 → 插件列表」里的插件描述。不动聊天输入、正文、代码和专名。

## 特性

> v0.1.1：语言判定改为「字母脚本比例 + 忽略 URL」，并加了「自己写入的译文不再当作新原文」的防回环保护；后台修复用同一判据。此前混合中文（含英文品牌/链接）的商店描述可能被判成英文，被反复回译成不同中文版本。

- **范围一：商店摘要**：按商店 bundle 的 CSS module token 匹配 `*_summary` / `*_summaryExpanded`，显式跳过自带中文的 `*_summaryZh`；
- **范围二：内置插件描述**：匹配插件列表卡片的 `*_cardDescription`（要求页面存在 `data-plugin-entry` 卡片），**插件名保持原文**；
- **任意目标语言**：`targetLang` 支持 BCP 47（zh/en/ja/de…）；同脚本直接跳过，异脚本才翻译；模型原样返回记 `unchanged`，不会反复请求；
- **纯显示**：只替换显示文本，不写会话、不写工作区；**没有悬浮按钮**（关闭方式见下）；
- **md5 磁盘缓存（v2）**：保存 `source + translation + attempts/status`；启动时整份快照一次读入，命中零请求；描述一变 md5 就变 → 自动重译，不会串旧译文；
- **被动触发，不轮询 DOM**：只在商店/内置插件页可见、或新卡片挂载时扫描（MutationObserver）；
- **后台修复只读缓存文件**：每 10 分钟、每批 4 条；每条最多 3 次，之后模型只回答“是否需要翻译”并写 `review.log`；
- **稳健翻译**：宿主侧逐段重试 + 占位符归一化（沿用 dsh-translate 的改进）。

## 开关（没有悬浮按钮）

- 关闭服务：在 profile cordis.patch.yml 覆盖 - id: dsh-shop-translate 的 config.enabled: false（重启生效）；
- 或直接从 dsh.profile.bundles 移除该插件；
- 关闭后已翻译的文本在下次页面加载时恢复原文，缓存文件保留（重新启用后仍命中）。

## 磁盘缓存（v2：原文 + 译文）

默认路径：

```
~/.dsh-shop-translate/cache.json
```

结构（纯文本，很轻）：

```json
{
  "version": 2,
  "targetLang": "zh",
  "entries": {
    "<md5>": { "source": "English summary ...", "translation": "中文译文", "at": 1765000000000 }
  }
}
```

行为：

- 客户端启动时调用宿主 `cacheAll`，把整份快照读进内存（文本很小，几 KB–几百 KB）；
- 扫描卡片时对摘要算 **md5**，命中且 `translation` 非空就直接替换文本，**0 次模型调用**；
- 新译文以 `{source, translation, at}` 通过 `cachePut` 合并回文件；写入是**原子**的（tmp + rename）+ 800ms 防抖；
- **v1 旧缓存自动迁移**：字符串条目变为 `{source:"", translation:<旧值>, at:0}`，不会丢失；
- `source` 留着原文，配合后台静默巡检判断“这条到底翻没翻”、也方便离线审计；
- 删除该文件即可清空缓存（下次会重新翻译）。

## 后台静默修复（只读缓存文件，不碰 DOM）

- **客户端不再轮询商店页面**：只在商店页可见/新卡片挂载时被动翻译一次（MutationObserver），避免与其他插件抢 DOM、也不干扰 agent 任务；
- 宿主每 **10 分钟**（可配）读一次 `cache.json`，挑出 `translation` 为空、`translation === source`、或 `source` 是英文但 `translation` 里没有中文的记录；
- **不会误伤中文描述**：`source` 本身含中文、或条目标了 `unchanged: true`（原文已是中文 / 纯专名，模型原样返回属正确）时一律跳过，不重试；
- 这些记录用缓存里保存的 `source` 重新翻译（每轮最多 4 条，`repairBatch` 可调），成功后写回缓存；
- 首次挂载后 90 秒会先跑一轮，之后按间隔执行；
- 关闭：`repairEnabled: false`；调间隔：`repairIntervalMs`（60s–24h）；调批量：`repairBatch`（1–20）。

这样整个“修复”链路只依赖本地文件，强度很低；描述不变的条目始终 md5 命中、零请求。

## 重试上限与模型复核

- **单次调用内**：`retries`（默认 2）只重试“占位符被改/丢失”或“英文原样返回”的段；
- **后台修复**：每条最多尝试 `repairMaxAttempts`（默认 3）次，失败计数写在缓存条目的 `attempts` 上，不会无限重试；
- **复核**：达到上限后，模型只回答一个二元问题——“这段纯英文是否值得翻译”，不需要推理链（`reasoningEffort: off`）：
  - 结论 `needsTranslation=false`（已是目标语言 / 纯专名 / 无散文）→ 条目记为 `status: "skip"`、`unchanged: true`，以后不再重试；
  - 结论 `true` → 条目记为 `status: "review"`，停止自动重试，留待人工/后续处理；
- **结论日志**：写入 `~/.dsh-shop-translate/review.log`（JSONL），每条包含 `key / source / action(skip|review) / attempts / reason / at`，可直接查看每次复核的判定与理由；
- 关闭复核：`reviewEnabled: false`（此时到上限直接标记 `review`）。

## 安装与管理

- 以 `file:./local-plugins/dsh-shop-translate` 形式登记在 profile 的 `dependencies`，pnpm 已安装；
- 因此它会出现在插件管理里（可像其它插件一样查看/停用），不再是被 pnpm 清掉的“散装包”；
- 更新代码时：改workspace 里的 `D:\deep seek work\plugins\dsh-shop-translate`，再同步到 profile 的 `local-plugins` 副本。

> 为什么用 md5 校验：缓存键就是原文内容的指纹。卡片描述不变 → 键不变 → 直接套用；描述变了 → 键变了 → 自动重译，避免“同 id 但描述更新”导致的错翻。

## 配置（`cordis.patch.yml` 覆盖 bundle 默认值）

```yaml
- id: dsh-shop-translate
  config:
    enabled: true
    targetLang: zh
    provider: ""            # 与 model 必须成对；空 = 跟随当前会话路由
    model: ""
    maxSegments: 12
    maxChars: 3000
    timeoutMs: 60000
    retries: 2              # 单段占位符失败后的重试次数
    cacheFile: ""           # 空 = ~/.dsh-shop-translate/cache.json
    reasoningEffort: off
    glossary: []
```

### 模型切换

| 场景 | provider | model |
| --- | --- | --- |
| 跟随默认会话模型 | （空） | （空） |
| 本地 Ollama（快、免费） | `qr-local` | `qwen3:4b` |
| 本地 Ollama（更稳） | `qr-local` | `qwen3:14b` |
| 云端 | `deepseek-official` | `deepseek-flash` |

商店摘要都是短文本，本地 `qwen3:4b` 通常就够；壁纸实时渲染时可优先云端以免占 GPU。

## 发布准备

- private: false、license: Apache-2.0、uthor: MechaVanguard、keywords/iles 已补；
- README.en.md、locale/en.json、locale/zh.json、icon.svg 已加入；
- 发布流程：
pm publish → 提交到插件商店索引（PR）。

## 安装位置

`%DSH_PROFILE_DIR%\node_modules\dsh-shop-translate\`，并已加入 profile 的 `dsh.profile.bundles`。

## 回滚

1. 从 profile `package.json` 的 `dsh.profile.bundles` 里删掉 `dsh-shop-translate`（备份：`package.json.bak-shoptr-*`）；
2. 删除 `node_modules/dsh-shop-translate`；
3. 重启 DSH。

## 测试

```powershell
node "D:\deep seek work\dsh-translate-upgrade\shop-cache.test.mjs"
# md5 OK（与 node:crypto 对比）
# cache-store OK（写入/防抖/重载）
```

## 已知限制

- 只覆盖卡片摘要（`summary` / `summaryExpanded`）；详情页其它描述块未纳入；
- 摘要节点若含子元素（高亮 span 等）会跳过，避免破坏结构；
- 商店改版导致 token 变化时，选择器按“后缀匹配”仍可能生效，必要时更新 `client/index.js` 的 `hasSummaryToken`。

## 多语言与插件管理页

- `targetLang` 支持任意 BCP 47 语言（`zh`、`en`、`ja`、`de`…）；客户端按“源文本脚本 vs 目标脚本”决定是否送翻：
  - 同脚本（英文→英文、中文→中文）直接跳过，不会产生请求；
  - 异脚本（英文→中文、中文→英文）才翻译；原样返回会按 `unchanged` 记录，不再反复重试；
  - 宿主引擎的“原样返回是否算失败”判断、后台修复的候选判断同样按脚本处理。
- 除了插件商店，**本机「设置 → 内置插件 → 插件列表」的描述也会自动翻译**：
  - 只匹配 `cardDescription` 节点（带 `data-plugin-entry` 卡片 gate），插件名保持原文；
  - 其余设置页面文本不碰。