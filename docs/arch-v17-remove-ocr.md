# 增量架构设计 · v17：移除本地 OCR，AI 成为唯一审核引擎

> 项目：图审哨兵 · 电商上新图审台（仓库：`图审工具`）
> 上游输入：`docs/prd-v17-remove-ocr.md`（v17 增量 PRD）、`README.md`（v16 现状）
> 变更性质：**做减法**（删引擎 / 删依赖 / 删资源 / 统一口径），不新增引擎、不新增后端、不换模型供应商、不引入新依赖
> 技术栈：Vite + React 18 + MUI 6 + Tailwind 体系（沿用现有 `src/index.css`）+ TypeScript strict
> 本文档为**唯一架构交付物**，不改动任何源码 / 测试 / 配置

---

## 0. 改动边界总览（先看这一页）

| 类别 | 结论 |
| --- | --- |
| 删除 | `tesseract.js` 依赖、`@tesseract.js-data/*` devDependencies、`public/tessdata` / `public/tesseract` / `public/tesseract-core`、`src/lib/ocr.ts`、`src/lib/ocrErrors.ts`、`src/lib/__tests__/ocrErrors.test.ts`、`scripts/e2e-ocr.mjs`、`deriveStatus` / `shouldTriggerAi` / `AI_LOW_CONFIDENCE_THRESHOLD` / `AiTrigger` / `ImageItem.ocr` / `ImageItem.ocrMs` / `AiAssistResult.trigger` / `AiSettings.enabled` / `AiSettings.always` |
| 迁移 | `loadImageElement` 从 `src/lib/ocr.ts` **迁到** `src/lib/files.ts`；`tushan.ai.v1` 载荷 v1/v2 → **v3**；`rematchItemWithRules` 的文本来源 `item.ocr` → `item.ai.quotes` |
| 保留不动 | `src/lib/matcher.ts`（**除注释外一行不改**）、`OcrResult / OcrWord / OcrLine` 类型（角色改为「文本证据模型」）、`matchOcr` / `matchAiQuotes` / `matchAiFindings` / `mergeAiResults` / `mergeHits`、规则库 141 条与豁免短语、`buildRulesPrompt`、`RulesDialog` / `ImportRulesDialog` 逻辑、`parseAiExtraction` 的 conclusion/level 推导、`requestAiExtraction` 重试策略与错误映射 |
| 新增（纯函数） | `hitRiskTier`、`deriveStatusFromAi`、`describeVerdict`、`aiStatusError`（均落在 `src/lib/audit.ts`）；`AI_BATCH_CONFIRM_THRESHOLD`（`src/lib/ai.ts`）；`OVERVIEW_TRANSCRIPT_MAX_CHARS`（`src/lib/export.ts`） |
| 不新增文件 | **零新增源码文件**（唯一「新文件」是归档目录 `qa/legacy-v16/README.md`）。所有改造落在现有文件上，避免无谓的抽象层 |
| 编译中间态 | T02–T09 期间 `npm run build` 不保证通过（`ImageItem.ocr` 已删、组件未改完），**T12 统一收口**。工程师请按任务顺序提交，不要在中间态试图「让 tsc 变绿」而回退设计 |

---

## 1. 实现方案与关键技术决策

### 1.1 核心难点与取舍

| 难点 | 决策 | 理由 |
| --- | --- | --- |
| **状态口径自相矛盾**（v16：AI 判红线但状态仍是疑似） | 引入 `hitRiskTier(hit)` + `deriveStatusFromAi(ai, hits)` 作为**唯一状态入口**，删掉 `deriveStatus(hits)` | 3 处调用点（批量审核 / 手动重新审核 / 规则沉淀复验）必须走同一函数；`hitIsDefinite` 降级为展示字段，不再参与状态推导 |
| **命中来源分档**（转写命中靠规则 `severity`，直接识别靠 `aiRiskLevel`，同处合并后两者都有） | `hitRiskTier = max(tier(severity), tier(aiRiskLevel))`，再叠加「低置信度转写命中封顶中档」 | 现有 `mergeAiResults` / `absorbDirectHit` 已保证合并后 `aiRiskLevel` 取更高档、`severity` 不降级，**合并逻辑无需重写** |
| **删掉 OCR 后 `matchOcr` 还要不要** | 保留 `matchOcr` + `OcrResult` 类型，`buildAiOcr(quotes)` 把转写行包装成 `OcrResult` 喂进去 | 删类型 = 重写 `matcher.ts` 的字符流、坐标映射（`mapMatchToBBox` / `bboxForWordIndexes`）与全文高亮（`wordIndexes` = quotes 下标），收益为零、风险极高 |
| **删 `ocr.ts` 会连带删掉 `loadImageElement`** | `loadImageElement` 迁到 `src/lib/files.ts` 并保留同名导出 | `App.tsx#addFiles` 靠它读 `item.width/height`，而宽高是 AI 请求归一化坐标换算的前提；漏迁会导致入队校验失效 |
| **单点依赖（无 Key 就什么都不能做）** | 所有审核入口前置 `ensureAiReady()`：toast + 打开 `AiSettingsDialog` + 不进入审核；`isAiReady` 只看 `apiKey` | 产品决策 D3；`enabled` / `always` 两个开关彻底删除，不再有「关闭后什么都不发生」的死路 |
| **规则沉淀闭环的复验文本从哪来** | `rematchItemWithRules(item, rules)` 改用 `item.ai.quotes` 重跑 `matchAiQuotes` | `item.ocr` 已不存在；转写文本是唯一可用文本证据，且不重新请求 AI（不产生费用） |
| **老用户设置迁移** | `tushan.ai.v1` 升 `version: 3`，读 v1/v2 载荷时丢弃 `enabled`/`always`、保留其余字段、Key 不动、以 v3 回写 | Key 单独存 `tushan.ai.key.v1`，不参与迁移，升级后「已就绪」判定自然成立 |

### 1.2 增量改动边界（文件级）

**删除（6 项）**

| 路径 | 说明 |
| --- | --- |
| `public/tessdata/`、`public/tesseract/`、`public/tesseract-core/` | ~10MB wasm + 中英文模型，v17 无任何引用 |
| `src/lib/ocr.ts` | tesseract worker / 预处理 / `buildOcrResult` / `preprocessImage` / `translateOcrStatus`（**`loadImageElement` 先迁走**） |
| `src/lib/ocrErrors.ts` | `OCR_*_TIMEOUT_*`、`OcrCancelledError`、`mapOcrError`（`isOcrCancelledError` 一并消失，App 的取消竞速逻辑一起删） |
| `src/lib/__tests__/ocrErrors.test.ts` | 6 个用例随引擎删除 |
| `scripts/e2e-ocr.mjs` | 真实 OCR 端到端脚本（P2-2 若补 mock 版另建 `scripts/e2e-ai-mock.mjs`，本轮不做） |
| `qa/` 下依赖 OCR / v16 口径的脚本与用例 | **不删，归档**到 `qa/legacy-v16/`（详见 §7.4） |

> 保留：`scripts/shots/`、`qa/logs/`、`qa/shots/`、`qa/downloads/` 等历史验收产物（作为 v12–v16 的回归证据保留，不影响构建；`qa/*` 整体归档时随目录一起移动）。

**迁移（3 项）**

| 项 | 从 | 到 |
| --- | --- | --- |
| `loadImageElement` | `src/lib/ocr.ts:297` | `src/lib/files.ts`（同名导出，实现逐字搬移：`new Image()` + `decoding='async'` + `onerror → Error('图片解码失败')`） |
| `tushan.ai.v1` 载荷 | `version: 2`（含 `enabled`/`always`） | `version: 3`（`model/baseUrl/detail/rememberKey`，无 `enabled`/`always`） |
| 复验文本源 | `item.ocr` | `item.ai.quotes` |

**明确不动（易被误改，务必注意）**

- `src/lib/matcher.ts`：一行逻辑都不改。文件内注释仍出现 `OCR` / `tesseract.js` 字样（描述算法来源），**属 PRD §14 允许的「注释除外」**，不要为了 grep 干净去改注释（改了不影响任何行为，反而制造 diff 噪声）。`LOW_CONFIDENCE_THRESHOLD = 55` 从 `audit.ts` 复用。
- `src/lib/types.ts` 的 `OcrResult` / `OcrWord` / `OcrLine`：**保留**，仅改注释（标注为「文本证据模型：由 `buildAiOcr` 从 `ai.quotes` 构造，供本地规则引擎复核」）。`MatchHit.origin` 类型收窄为 `'ai' | 'ai-direct'`，注释去掉 ocr 分支。
- `src/index.css` 中的 `.ocr-*` 类名（`.ocr-text` / `.ocr-line` / `.ocr-word` / `.ocr-toolbar` / `.ocr-empty` / `.ocr-legend`）：**不重命名**。它们现在服务于「转写文本」Tab；重命名要动 20+ 处样式与 JSX，回归风险 > 收益。**唯一要求**：不要新增带 `ocr` 字样的新类名。
- `src/lib/aiCompliancePrompt.ts`、`src/lib/rules.ts`、`src/lib/storage.ts`、`src/lib/demoImages.ts`（仅 2 行注释）、`src/lib/utils.ts`、`src/lib/regexSafety.ts`、`RulesDialog.tsx`（仅 1 句文案）。

### 1.3 审核链路（v17 唯一链路）

```
入队：validateImageFile → loadImageElement（files.ts）→ item.width/height
审核：ensureAiReady()
  → item.ai = {status:'running'}
  → runAiAssist({ url, width, height, settings, rules, signal })     // encodeImageForAi → POST /chat/completions → parseAiExtraction
  → matchAiQuotes(ai, w, h, rules)      // 转写文本 → buildAiOcr → matchOcr，命中 origin:'ai'
  → matchAiFindings(ai.findings, rules, w, h)   // 非灰度 finding → origin:'ai-direct'
  → mergeAiResults([], aiQuotes, direct)        // 第一参恒为 []（已无本地 OCR 命中）
  → deriveStatusFromAi(ai, merged)              // 唯一状态入口
```

单张图片 **恰好 1 次请求**（可重试错误最多 2 次、400/422 兼容重试 1 次），与 v16 `always=true` 时相同。

### 1.4 `AiSettings` v3 结构与迁移细节

```ts
// src/lib/aiSettings.ts
export interface AiSettings {
  apiKey: string;                 // 必填（唯一前置条件）
  model: string;                  // 默认 deepseek-flash，落盘前做别名归一
  baseUrl: string;                // 默认 https://api.deepseek.com
  detail: 'low' | 'original';     // 默认 original
  rememberKey: boolean;           // 默认 true（false → 仅 sessionStorage）
}
export const AI_SETTINGS_STORAGE_VERSION = 3;
export const DEFAULT_AI_SETTINGS: AiSettings = { apiKey: '', model: DEEPSEEK_DEFAULT_MODEL, baseUrl: DEEPSEEK_DEFAULT_BASE_URL, detail: 'original', rememberKey: true };
export function isAiReady(settings: AiSettings): boolean; // return (settings.apiKey ?? '').trim() !== ''
```

迁移（`loadAiSettings`，全部包 try/catch，任何异常回退默认、不抛错）：

1. 读到 `version !== 3`（v1 / v2 / 无 `version` / 非法 JSON）→ 归一化 `model / baseUrl / detail / rememberKey`（**忽略载荷里的 `enabled` / `always`**，不报错、不告警）→ 以 `{version: 3, model, baseUrl, detail, rememberKey}` 回写 localStorage（回写失败静默忽略，本次会话仍以内存态生效）。
2. 已是 `version: 3` → 直接归一化读取，**不重复回写**（避免每次启动写盘）。
3. `apiKey` 始终从 `tushan.ai.key.v1` 读取（`rememberKey ? localStorage : sessionStorage`），**不参与迁移**；老用户填过的 Key 升级后仍在。
4. 载荷损坏 / `localStorage` 不可用（`SecurityError` / 无 `window`）→ 回退 `DEFAULT_AI_SETTINGS`。
5. `normalizeAiSettings(input)` 的入参类型为 `Partial<AiSettings>`：传入对象里即便残留 `enabled` / `always`（旧调用点、旧测试、旧 QA 脚本）也被**静默丢弃**，返回值只含 5 个字段 —— 这是向后兼容的关键，请勿改成严格校验抛错。

> README「升级说明」必须写明：v16 里 `enabled: false` 的用户升级后，设置弹窗不再问「是否启用」，只要填过 Key 即处于「已就绪」。

### 1.5 P1 / P2 取舍（架构结论，供工程师直接执行）

| ID | 结论 | 实现要点 / 不做理由 |
| --- | --- | --- |
| P1-1 | **做** | 弹窗删 `enabled` / `always` 两个 `Switch` 与「触发策略」说明块；未配 Key 时顶部渲染警告条「未配置 API Key，无法开始审核」；「使用前请知悉」按 §6.3 文案重写 |
| P1-2 | **做** | `TopBar` 删 `aiEnabled` / `aiAlways` 两个 prop，改 `aiReady` + 新增 `allDone`；隐私徽标**恒为琥珀色**；按钮「AI 设置」+ 状态「待配置 Key」/「已就绪」；并发 label「AI 并发」；导出菜单去「含 OCR 全文」 |
| P1-3 | **做** | `DetailPanel` 第二 Tab 改「转写文本」，数据源 `ai.quotes`，复用 `hitByWord` 高亮（`wordIndexes` 即 quotes 下标，`buildAiOcr` 已保证 1 行 = 1 词 = 1 下标） |
| P1-4 | **做** | `PreviewStage`「显示转写框」，跳过 `bbox.w<=0 || bbox.h<=0` 的 quote；副信息 `AI {formatDuration(ai.ms)} · 转写 N 行` |
| P1-5 | **做** | `EmptyState` 文案 + `handleDemo` 前置 Key 校验（未配 → toast + 打开弹窗，**不生成演示图片**） |
| P1-6 | **做** | `StatsBar`「审核失败」；「待复核」卡 hint 追加 `AI 累计 X tokens`（`aiTotalTokens > 0` 时才显示，与「已复核 N」用 ` · ` 连接） |
| P1-7 | **做** | 阈值常量 `AI_BATCH_CONFIRM_THRESHOLD = 10`（`ai.ts`）+ 会话级 `aiBatchConfirmedRef`（**不落盘**）；确认框用 App 内联的 MUI `Dialog`（promise 化），不用 `window.confirm`（嵌入式环境与自动化脚本都不可靠） |
| P1-8 | **做** | 仅文案（`AiRuleDialog` 标题/底部说明 + 沉淀按钮 `title` + toast） |
| P2-1 | **做（成本≈1 行）** | `buildReportJson` 增加 `schemaVersion: 2`；v16→v17 字段差异说明写进 README「升级说明」，**不单独出文档** |
| P2-2 | **不做** | mock 端到端脚本 ≈ 900 行新代码，且 v16 的 QA 资产已整体归档；本轮验收以单测 + 手工/已有脚本为准，记入待办 |
| P2-3 | **不做** | 429 自动降并发会改变「并发设置由用户显式控制」的语义，且与「审核中禁止改并发」冲突；改为 README「并发 2 时注意 429」+ 沿用 429 重试 1 次 |
| P2-4 | **做（成本≈1 常量）** | `OVERVIEW_TRANSCRIPT_MAX_CHARS = 2000`（PRD §12.1 本就要求 2000 截断），用 `truncate()` 拼接后截断并加 `…` |

---

## 2. 文件清单（相对路径 + 动作 + 职责）

### 2.1 删除

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `public/tessdata/`（chi_sim / eng `.traineddata.gz`） | 删除目录 | tesseract 语言模型 |
| `public/tesseract/`（`worker.min.js`） | 删除目录 | tesseract worker |
| `public/tesseract-core/`（`tesseract-core-*.wasm(.js)`） | 删除目录 | tesseract wasm core |
| `src/lib/ocr.ts` | 删除 | worker 生命周期 / 预处理 / `buildOcrResult` / `preprocessImage` / `translateOcrStatus`（`loadImageElement` 已迁出） |
| `src/lib/ocrErrors.ts` | 删除 | OCR 超时常量、取消错误、错误中文化 |
| `src/lib/__tests__/ocrErrors.test.ts` | 删除 | 6 个用例随引擎删除 |
| `scripts/e2e-ocr.mjs` | 删除 | 真实 OCR 端到端脚本 |
| `qa/legacy-v16/**` | 新增（移动） | `qa/*.mjs`、`qa/*.qa.test.ts`、`qa/downloads`、`qa/shots`、`qa/logs`、`qa/fixtures`、`qa/vitest.qa.config.ts` 中与 OCR/v16 口径绑定的脚本与用例整体归档 + 说明 README |

### 2.2 修改

| 路径 | 动作 | 职责（v17 变更点） |
| --- | --- | --- |
| `package.json` | 修改 | 移除 `tesseract.js`、`@tesseract.js-data/chi_sim`、`@tesseract.js-data/eng`；`description` 改为「AI 审核 + 规则库复核」；保留 `playwright-core`（归档脚本仍引用） |
| `package-lock.json` | 修改 | 由 `npm install` 重新生成（勿手改），确认无 `tesseract.js` / `tesseract.js-core` 条目 |
| `.gitignore` | 修改 | 删除 `/chi_sim.traineddata`、`/eng.traineddata` 与 tessdata 注释 |
| `vite.config.ts` | 修改 | 仅改顶部注释（去掉「public/ 下的 tesseract 资源会原样复制到 dist」） |
| `index.html` | 修改 | `meta description` 去掉「浏览器本地 OCR」「图片不上传服务器」，改为「AI 逐张审核（合规意见 + 逐行转写证据）+ 规则库复核」 |
| `src/lib/files.ts` | 修改 | **新增 `loadImageElement(url): Promise<HTMLImageElement>`**（从 `ocr.ts` 逐字搬移，导出名不变） |
| `src/lib/types.ts` | 修改 | 删 `ImageItem.ocr` / `ImageItem.ocrMs` / `AiTrigger` / `AiAssistResult.trigger`；`HitOrigin = 'ai' \| 'ai-direct'`；`OcrResult` 注释改「文本证据模型」；`AiAssistStatus` 注释说明 `skipped` 仅历史兼容；`MatchHit.origin` 注释去 ocr 分支 |
| `src/lib/ai.ts` | 修改 | 删 `shouldTriggerAi` / `AiTriggerInput` / `AI_LOW_CONFIDENCE_THRESHOLD` / `RunAiAssistInput.trigger` / `runAiAssist` 返回值里的 `trigger`；删 `import { hitIsDefinite } from './audit'`（仅 shouldTriggerAi 用到）；新增 `AI_BATCH_CONFIRM_THRESHOLD = 10`；文件头注释同步 |
| `src/lib/aiSettings.ts` | 修改 | v3：`AiSettings` 去 `enabled`/`always`，`AI_SETTINGS_STORAGE_VERSION = 3`，`StoredAiSettings` 去两字段，`normalizeAiSettings` 忽略未知字段，`loadAiSettings` v1/v2→v3 迁移，`isAiReady` 只看 `apiKey`，文件头注释重写 |
| `src/lib/audit.ts` | 修改 | **新增** `hitRiskTier` / `deriveStatusFromAi` / `describeVerdict` / `aiStatusError` / `AI_UNREADABLE_MESSAGE` / `RISK_TIER_*` 常量；**删除** `deriveStatus`；`hitCertaintyLabel` 重定义；`hitIsDefinite` 收窄；`STATUS_LABEL.processing/failed`、`FINAL_LABEL.failed` 改文案；`computeReviewSummary` 的 `aiHits` 口径改为「全部命中」 |
| `src/lib/ruleSuggestion.ts` | 修改 | `rematchItemWithRules` 改用 `item.ai.quotes`（`matchAiQuotes`）+ `deriveStatusFromAi`；返回值 `ocrHitsBefore/After` → `transcriptHitsBefore/After`；删 `matchOcr` 直调；文件头注释更新 |
| `src/lib/export.ts` | 修改 | §12 全部列名/列值/JSON 字段；`originLabel` 去 OCR 分支；`aiSummary` 状态文案；报告信息「说明」v17 重写 + 统计行改名；`OVERVIEW_TRANSCRIPT_MAX_CHARS`；JSON 加 `schemaVersion: 2`、删 `ocrMs/ocrConfidence/ocrText/ocrWords` 与 `ai.trigger` |
| `src/App.tsx` | 修改 | 删 OCR 全部调度（worker/`terminateGracefully`/`cancelSignal`/`bootAbort`/`postMessage` 噪声兜底/`describeOcrError`）；`startAudit` 重写为 AI 单链路；`ensureAiReady()` 前置校验；`handleAiReview` 去 `trigger`、走 `deriveStatusFromAi`；`handleDemo` 前置 Key 校验；`handleConfirmRuleDraft` 改 quotes 复验 + 新 toast；`handleSaveAiSettings` toast；新增批量确认 Dialog；`unhandledrejection` 监听删除；TopBar/DetailPanel props 同步 |
| `src/components/TopBar.tsx` | 修改 | 隐私徽标恒定琥珀色 + 新文案；按钮「AI 设置」+ 状态文案；prop `aiEnabled`/`aiAlways` → `aiReady`，新增 `allDone`；并发 label；导出菜单文案；`title` 说明数据出境/费用 |
| `src/components/AiSettingsDialog.tsx` | 修改 | 删两个 `Switch` 与触发策略说明；未配 Key 警告条；「使用前请知悉」重写；保存按钮「保存」 |
| `src/components/DetailPanel.tsx` | 修改 | 三 Tab 改名（命中详情 / 转写文本 / AI 审核意见）；结论区 verdict 改用 `describeVerdict(item)`；删 `AI_TRIGGER_LABEL` 与「触发原因」；转写 Tab 数据源 `ai.quotes`；命中卡片 `OCR 置信度` → `转写置信度`；「重新 AI 审核此图」按钮；底部提示新口径；空态去 OCR |
| `src/components/PreviewStage.tsx` | 修改 | 「显示 OCR 词框」→「显示转写框」，数据源 `ai.quotes`（跳过全 0 框）；副信息去 `OCR xx ms` / 页面置信度，改 `AI {ms} · 转写 N 行`；「识别失败」→「审核失败」；「重试」→「重新 AI 审核」 |
| `src/components/EmptyState.tsx` | 修改 | 首屏文案、卖点卡「本地 OCR · 中英双语」→「AI 全图审核 · 规则库协同」、eyebrow 去「全流程本地处理」、`empty-desc` 去「不会离开这台电脑」 |
| `src/components/StatsBar.tsx` | 修改 | 「识别失败」→「审核失败」；「待复核」hint 追加 tokens |
| `src/components/AiRuleDialog.tsx` | 修改 | 标题/底部说明/按钮文案去 OCR（P1-8），字段与校验不动 |
| `src/components/RulesDialog.tsx` | 修改（1 行） | `mode === 'regex'` 提示「回退 OCR 原文」→「回退转写原文」 |
| `src/components/ImageQueue.tsx` | 不改 | 标签走 `STATUS_LABEL`，自动联动 |
| `src/lib/demoImages.ts` | 修改（2 行注释） | 「保证 tesseract 可稳定识别」→「保证 AI 转写可稳定识别」 |
| `src/lib/__tests__/audit.test.ts` | 重写 | 新口径真值表 19 行 + `hitRiskTier` + `describeVerdict` + 新标签 |
| `src/lib/__tests__/aiSettings.test.ts` | 修改 | v1/v2→v3 迁移、`isAiReady`、无 `enabled`/`always` |
| `src/lib/__tests__/export.test.ts` | 修改 | 新列名/列值/JSON 字段/报告信息说明 |
| `src/lib/__tests__/ruleSuggestion.test.ts` | 修改 | `rematchItemWithRules` fixture 改 `ai.quotes`，字段改名 |
| `src/lib/__tests__/ai.test.ts` | 修改 | 删 `shouldTriggerAi`（约 30 行）+ `AI_LOW_CONFIDENCE_THRESHOLD` 断言 + 8 处 `trigger` 相关断言 |
| `src/lib/__tests__/matcher.test.ts` | 修改（3–4 处） | `deriveStatus(hits)` → `deriveStatusFromAi(undefined, hits)`，核对期望值 |
| `README.md` | 重写相关章节 | 定位/功能总览/目录结构/关键实现/判定口径/导出/测试/已知限制/隐私与数据出境/升级说明（v16→v17） |

### 2.3 新增

| 路径 | 动作 | 职责 |
| --- | --- | --- |
| `qa/legacy-v16/README.md` | 新增 | 说明「v16 基线 QA 资产，依赖已移除的本地 OCR 与 v16 判定口径（AI 命中恒疑似），不随 v17 维护；`qa/vitest.qa.config.ts` 的 include 只匹配 `qa/*.qa.test.ts`，子目录自动跳过」 |
| `docs/arch-v17-remove-ocr.md` | 新增 | 本文档 |

> 说明：本轮**不新增任何 `src/` 下的文件**。`loadImageElement` 进 `files.ts`、`hitRiskTier`/`deriveStatusFromAi`/`describeVerdict` 进 `audit.ts`、批量确认 Dialog 内联在 `App.tsx`（约 40 行），都不新开文件。

---

## 3. 数据结构与接口签名

### 3.1 `src/lib/audit.ts`（核心：判定口径单一入口）

```ts
import type {
  AiAssistResult, AiConclusion, AiRiskLevel, AiRiskType, HumanReview, ImageItem,
  ImageStatus, MatchHit, QueueFilter, ReviewSummary, Severity,
} from './types';
import { LOW_CONFIDENCE_THRESHOLD } from './matcher'; // 55，单一来源

/* ---------------------------- 展示标签 ---------------------------- */

export const STATUS_LABEL: Record<ImageStatus, string> = {
  pending: '待审核',
  processing: '审核中',        // v16: 识别中
  violation: '违规',
  suspected: '疑似',
  passed: '通过',
  failed: '审核失败',          // v16: 识别失败
};

export const FINAL_LABEL: Record<FinalConclusion, string> = {
  violation: '违规',
  suspected: '疑似',
  passed: '通过',
  failed: '审核失败',          // v16: 识别失败
  pending: '待审核',
};

/** 命中是否为「确定命中」——仅用于展示与导出（v17 起不再参与状态推导） */
export function hitIsDefinite(hit: MatchHit): boolean {
  return hit.origin === 'ai' && hit.certainty === 'exact' && !hit.lowConfidence;
}

/** 命中的展示确定性标签（v17 重定义） */
export function hitCertaintyLabel(hit: MatchHit): string {
  if (hit.origin === 'ai-direct') {
    return hit.aiRiskLevel ? `AI 判定（${AI_RISK_LEVEL_LABEL[hit.aiRiskLevel]}）` : 'AI 判定';
  }
  if (hit.lowConfidence) return '疑似（AI 转写·低置信度）';
  if (hit.certainty === 'exact') return '确定（AI 转写）';
  return '疑似（AI 转写）';
}

/* ---------------------------- 风险档 ---------------------------- */

/** 风险档：0=无 1=低 2=中 3=高 4=红线 */
export type RiskTier = 0 | 1 | 2 | 3 | 4;
export const RISK_TIER_VIOLATION = 3;            // ≥3 → 违规
export const RISK_TIER_SUSPECTED_MIN = 1;        // ≥1 → 疑似
export const RISK_TIER_LOW_CONFIDENCE_CAP = 2;   // 低置信度转写命中封顶「中」
export const HIT_LOW_CONFIDENCE_THRESHOLD = LOW_CONFIDENCE_THRESHOLD; // 55

const SEVERITY_TIER: Record<Severity, RiskTier> = { high: 3, medium: 2, low: 1 };
const AI_RISK_TIER: Record<AiRiskLevel, RiskTier> = { redline: 4, high: 3, medium: 2, low: 1, gray: 0 };

/**
 * 单条命中的风险档（PRD §7.2）：
 *   tier = max(tier(severity), tier(aiRiskLevel))
 *   再叠加：origin === 'ai'（转写复核命中）且 lowConfidence → 封顶为 2（中）
 * 注：origin 缺省（历史数据）视为 'ai'；灰度 finding 不会落成命中（tier 0 仅作兜底）。
 */
export function hitRiskTier(hit: MatchHit): RiskTier {
  const tier = Math.max(
    SEVERITY_TIER[hit.severity] ?? 0,
    hit.aiRiskLevel ? AI_RISK_TIER[hit.aiRiskLevel] ?? 0 : 0,
  );
  const origin = hit.origin ?? 'ai';
  if (origin === 'ai' && hit.lowConfidence && tier > RISK_TIER_LOW_CONFIDENCE_CAP) {
    return RISK_TIER_LOW_CONFIDENCE_CAP;
  }
  return tier as RiskTier;
}

/* ---------------------------- 状态推导（唯一入口） ---------------------------- */

/** AI 不可读且无任何发现时的错误文案（PRD 真值表 #11） */
export const AI_UNREADABLE_MESSAGE = 'AI 未能读出图片文字（readable=unreadable），请人工复核该图片';

/**
 * 由 AI 结果 + 命中列表推导图片机器状态（PRD §7.3，按顺序短路）：
 *  1) ai.status 非 ok：running→processing / cancelled|skipped→pending / error→failed
 *  2) 命中 maxTier ≥ 3 → violation
 *  3) overall.conclusion==='redline' 或 overall.level ∈ {redline, high} → violation
 *  4) 命中 maxTier ≥ 1 → suspected
 *  5) overall.conclusion==='risky' 或 overall.level ∈ {medium, low} → suspected
 *  6) ai.status==='ok' && ai.readable==='unreadable' → failed
 *  7) 其余 → passed
 * 说明：文件校验 / 解码失败在入队阶段就已置 failed，不会走到这里（无 ai 时该函数按 2)–7) 兜底）。
 */
export function deriveStatusFromAi(ai: AiAssistResult | undefined, hits: MatchHit[]): ImageStatus {
  const list = Array.isArray(hits) ? hits : [];
  if (ai) {
    if (ai.status === 'running') return 'processing';
    if (ai.status === 'cancelled' || ai.status === 'skipped') return 'pending';
    if (ai.status === 'error') return 'failed';
  }
  const maxTier = list.reduce<RiskTier>((max, hit) => {
    const tier = hitRiskTier(hit);
    return tier > max ? tier : max;
  }, 0);
  const overall = ai?.overall;
  if (maxTier >= RISK_TIER_VIOLATION) return 'violation';
  if (overall && (overall.conclusion === 'redline' || overall.level === 'redline' || overall.level === 'high')) {
    return 'violation';
  }
  if (maxTier >= RISK_TIER_SUSPECTED_MIN) return 'suspected';
  if (overall && (overall.conclusion === 'risky' || overall.level === 'medium' || overall.level === 'low')) {
    return 'suspected';
  }
  if (ai && ai.status === 'ok' && ai.readable === 'unreadable') return 'failed';
  return 'passed';
}

/** 由状态推导得到的失败原因（仅 readable=unreadable 且无命中时返回文案，其余 undefined） */
export function aiStatusError(ai: AiAssistResult | undefined, status: ImageStatus): string | undefined {
  if (status !== 'failed') return undefined;
  if (ai?.status === 'ok') return AI_UNREADABLE_MESSAGE;   // 不可读
  return ai?.error ?? undefined;                            // error 分支已由调用方写入
}

/** 结论区一句话说明（PRD §7.4 模板；供 DetailPanel 与单测共用） */
export function describeVerdict(item: Pick<ImageItem, 'status' | 'ai' | 'matches' | 'error'>): string;

/* ---------------------------- 统计 ---------------------------- */

export function computeReviewSummary(items: ImageItem[]): ReviewSummary;
// v17 变化：aiHits 累加「全部命中」（已无本地 OCR 命中）；aiDirectHits 仅 origin==='ai-direct'；
// fuzzyHits 语义 = 非确定命中（!hitIsDefinite）；tokens 三项累计不变（不限 ai.status）；无任何 OCR 统计
```

`describeVerdict` 逐行映射（实现见 §6.4 文案表）：`pending/processing/failed` 直出；`passed` 按 `readable==='partial'` / 灰度 k>0 / 默认；`violation` 按 hits=0（未定位）/ 含 direct / 全转写；`suspected` 按 hits=0 / 全低置信度 / 含 direct / 全转写。

### 3.2 `src/lib/ai.ts`（删减 + 1 常量）

```ts
export const AI_BATCH_CONFIRM_THRESHOLD = 10;   // 待审 ≥ 10 张时二次确认（P1-7，会话内只确认一次）

export interface RunAiAssistInput {
  url: string;
  width: number;
  height: number;
  settings: AiRequestSettings;
  signal?: AbortSignal;
  rules?: Rule[];
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  retryDelayMs?: number;
  // ❌ 删除 trigger
}

export async function runAiAssist(input: RunAiAssistInput): Promise<AiAssistResult>;
// 返回结果不再含 trigger；ok/error/cancelled 三种 status

// ❌ 删除：shouldTriggerAi、AiTriggerInput、AI_LOW_CONFIDENCE_THRESHOLD
// ✅ 保留（签名一字不改）：buildRulesPrompt、buildAiRequestBody、parseAiExtraction、
//    buildAiOcr、matchAiQuotes、matchAiFindings、mergeHits、mergeAiResults、
//    extractAiContent、parseAiUsage、mapAiHttpError、requestAiExtraction、encodeImageForAi、
//    testAiConnection、resolveAiModel、AiRequestError、AiCancelledError、AI_DIRECT_RULE_ID
```

### 3.3 `src/lib/aiSettings.ts`

```ts
export interface AiSettings { apiKey: string; model: string; baseUrl: string; detail: 'low' | 'original'; rememberKey: boolean; }
export const AI_SETTINGS_STORAGE_VERSION = 3;
export const DEFAULT_AI_SETTINGS: AiSettings;
export function normalizeAiSettings(input: Partial<AiSettings> | null | undefined): AiSettings; // 丢弃未知字段
export function loadAiSettings(): AiSettings;   // v1/v2 → v3 迁移 + 回写
export function saveAiSettings(settings: AiSettings): void;
export function clearAiSettings(): void;
export function isAiReady(settings: AiSettings): boolean;  // 只看 apiKey
export function normalizeAiBaseUrl(input: unknown): string;
export function normalizeAiModel(input: unknown): string;
export function normalizeAiDetail(input: unknown): 'low' | 'original';
```

### 3.4 `src/lib/files.ts`（新增迁移项）

```ts
/** 加载图片元素（读取 naturalWidth/naturalHeight 用于入队校验与坐标换算）；从 ocr.ts 迁入，行为不变 */
export function loadImageElement(url: string): Promise<HTMLImageElement>;
```

### 3.5 `src/lib/ruleSuggestion.ts`

```ts
export interface RematchItemResult {
  item: ImageItem;
  /** 复验前转写命中数（origin === 'ai'） */
  transcriptHitsBefore: number;
  /** 复验后转写命中数 */
  transcriptHitsAfter: number;
  /** 被新转写命中吸收的 ai-direct 命中数 */
  absorbedDirect: number;
  /** 命中列表或状态是否发生变化 */
  changed: boolean;
}

/**
 * 用当前图片已有 AI 转写文本 + 新规则库重新复核（不重新请求 AI）：
 *  - 无 item.ai 或 quotes 为空 → 原样返回（changed=false，前后计数均为 0）；
 *  - 以 item.ai.quotes 重跑 matchAiQuotes(ai, w, h, rules) → 新转写命中（origin:'ai'）；
 *  - 与现有 ai-direct 命中经 mergeAiResults([], newQuoteHits, directHits) 合并（同处 direct 被吸收，风险档取更高）；
 *  - status = deriveStatusFromAi(item.ai, merged)（单一入口）；
 *  - 不修改入参，保留 humanReview / ai / error 等字段；error 仅在状态不为 failed 时清空。
 */
export function rematchItemWithRules(item: ImageItem, rules: Rule[]): RematchItemResult;
```

> 关键点：复验后命中的 `origin` 一律为 `'ai'` 或 `'ai-direct'`（**不再有 `'ocr'` / `undefined`**），因此 `hit.origin` 断言要从 `toBeUndefined()` 改成 `toBe('ai')`。

### 3.6 `src/lib/export.ts`（签名不变，内容变）

```ts
export const OVERVIEW_HEADERS: string[];   // 17 列：[10]='审核耗时(ms)' [12]='AI 转写文本' [16]='AI 审核'
export const HIT_HEADERS: string[];        // 28 列：[12]='转写上下文' [24]='命中来源'（只剩 2 种取值）
export const OVERVIEW_TRANSCRIPT_MAX_CHARS = 2000;

export function buildOverviewRows(items: ImageItem[], meta: ExportMeta): unknown[][];
export function buildHitRows(items: ImageItem[], meta: ExportMeta): unknown[][];
export function buildRuleRows(rules: Rule[]): unknown[][];              // 不变
export function buildAiOpinionRows(items: ImageItem[]): unknown[][];    // 不变（18 列）
export function buildReportJson(items: ImageItem[], rules: Rule[], meta: ExportMeta): Record<string, unknown>;
export function runExport(kind: ExportKind, items: ImageItem[], rules: Rule[]): void; // 不变
```

`buildReportJson` 字段变化：

```ts
{
  schemaVersion: 2,                       // 新增（P2-1）
  items: [{
    // ❌ 删除：ocrMs / ocrConfidence / ocrText / ocrWords
    ai: { /* ❌ 删除 trigger */ quotes, overall, findings, pending, terms, attempts, truncated, readable, note, status, model, ms, error, reason, usage },
    hits: [{ origin: hit.origin ?? 'ai', originLabel, certaintyLabel, definite, aiRiskLevel, /* … 其余不变 */ }],
  }],
  summary: { /* ai* 与 tokens 字段不变；fuzzyHits = 非确定命中数 */ },
}
```

### 3.7 组件 props 变化

```ts
// TopBar.tsx
interface TopBarProps {
  ruleTotal: number; ruleEnabled: number;
  running: boolean; canStart: boolean; hasItems: boolean; queueCollapsed: boolean; concurrency: number;
  aiReady: boolean;        // ← 替换原 aiEnabled / aiAlways
  allDone: boolean;        // ← 新增：队列内所有有效图片都已出结论（tooltip 提示会重新请求并计费）
  onStart: () => void; onCancel: () => void;
  onOpenRules: () => void; onOpenAi: () => void;
  onExport: (kind: ExportKind) => void;
  onConcurrencyChange: (value: number) => void;
  onToggleQueue: () => void;
}

// AiSettingsDialog.tsx（props 不变，行为变）
interface AiSettingsDialogProps { open: boolean; settings: AiSettings; onClose: () => void; onSave: (next: AiSettings) => void; }
// 内部：draft 只含 5 字段；!draft.apiKey.trim() 时顶部渲染警告条；无 enabled/always Switch

// DetailPanel.tsx（props 不变）
// 数据来源变化：转写 Tab 读 item.ai.quotes（不再读 item.ocr）；verdict 读 describeVerdict(item)

// PreviewStage.tsx（props 不变）
// showWords 语义：显示「转写框」，读 item.ai.quotes，跳过 bbox.w<=0 || bbox.h<=0

// EmptyState.tsx / StatsBar.tsx / AiRuleDialog.tsx / ImageQueue.tsx：props 不变
```

### 3.8 `App.tsx` 关键内部函数（行为约定）

```ts
/** 所有审核入口的统一前置校验：未配 Key → toast + 打开设置弹窗 + 返回 false（不进入审核） */
const ensureAiReady: () => boolean;

/** 批量/单张统一入口：显式传 targets 时按传入列表审核 */
const startAudit: (explicit?: ImageItem[]) => Promise<void>;

/** 单张审核（含「重新审核」）：直接委托 startAudit([item])，前置校验同样生效 */
const startSingle: (id: string) => void;

/** 详情面板「重新 AI 审核此图」：单张重跑，manualAiId 期间禁止批量 */
const handleAiReview: () => Promise<void>;

/** 演示图片：先 ensureAiReady()，未配 Key 不生成图片 */
const handleDemo: () => Promise<void>;

/** 待审 ≥ AI_BATCH_CONFIRM_THRESHOLD 时弹确认框（promise 化，会话内只问一次） */
const confirmBatch: (count: number) => Promise<boolean>;
```

---

## 4. 程序调用流程

### 4.1 批量审核 `startAudit`（含 Key 校验、失败 / 取消 / 不可读分支）

```mermaid
sequenceDiagram
    autonumber
    actor U as 运营
    participant App as App.tsx
    participant Cfg as aiSettings
    participant AI as lib/ai
    participant API as DeepSeek API
    participant MT as matcher / lib/ai(match*)
    participant AU as lib/audit
    participant DLG as AiSettingsDialog / 确认框

    U->>App: 点击「开始审核」
    App->>App: targets = items.filter(url && width>0)
    alt targets 为空
        App-->>U: toast「队列中没有可审核的图片」
    end
    App->>Cfg: isAiReady(aiSettingsRef.current)
    alt 未配置 API Key
        App-->>U: toast「请先在 AI 设置中配置 DeepSeek API Key」
        App->>DLG: setAiOpen(true)
        Note over App: 不进入审核，队列状态不变
    end
    App->>App: 无启用规则 → toast（不阻断）
    opt targets.length >= AI_BATCH_CONFIRM_THRESHOLD 且本会话未确认
        App->>DLG: confirmBatch(N)
        DLG-->>App: 取消 → return
    end
    App->>App: runId++ / runningRef=true / aiAbort=new AbortController()
    App->>App: 目标项重置 status=pending, matches=[], ai=undefined, humanReview=none

    loop 并发通道 1..concurrency（默认 1）
        App->>App: status=processing；ai={status:'running', model}
        App->>AI: runAiAssist({url,width,height,settings,rules,signal})
        AI->>API: POST {baseUrl}/chat/completions (thinking:disabled, max_tokens:12288, json_object, 规则库块)
        API-->>AI: choices[0].message.content (JSON)
        AI->>AI: parseAiExtraction(content, w, h)

        alt ai.status === 'ok'
            AI-->>App: {status:'ok', quotes, overall, findings, pending, terms, usage, attempts, readable}
            App->>MT: matchAiQuotes(ai, w, h, rules)
            MT-->>App: 转写命中（origin:'ai'）
            App->>MT: matchAiFindings(ai.findings, rules, w, h)
            MT-->>App: 直接识别命中（origin:'ai-direct'，灰度跳过）
            App->>MT: mergeAiResults([], aiQuotes, direct)
            MT-->>App: merged（hit-1..n）
            App->>AU: deriveStatusFromAi(ai, merged)
            AU-->>App: violation / suspected / passed / failed
            alt 状态为 failed（readable=unreadable 且无发现）
                App->>App: updateItem({ai, matches, status:'failed', error: AI_UNREADABLE_MESSAGE})
            else 其他
                App->>App: updateItem({ai, matches, status, error: undefined})
            end
        else ai.status === 'cancelled'（用户取消 / abort）
            AI-->>App: {status:'cancelled'}
            App->>App: updateItem({status:'pending', matches:[], error:undefined, ai:{status:'cancelled'}})
            Note over App: 不计入失败，已完成结果保留
        else ai.status === 'error'（401/402 不重试；429/5xx/超时/空/非法JSON/截断重试 1 次；400/422 兼容重试）
            AI-->>App: {status:'error', error, attempts, usage}
            App->>App: updateItem({status:'failed', matches:[], ai, error: ai.error})
        end
        App->>App: completed++；pushRun({stage:'AI 审核中', currentName})
    end

    App->>App: 收尾：processing → pending；runningRef=false；runId 校验
    App-->>U: toast「审核完成：共 N/N 张」/「已取消审核，已完成 X/N 张」
```

取消路径（`cancelAudit`）：`cancelRef=true` → `aiRunAbortRef.abort()`（**只剩这一个中止源**，`bootAbort` / `cancelSignal` 已随 OCR 删除）→ 顶栏立即复位「开始审核」。`runId` 令牌校验保留：过期回调一律丢弃。

### 4.2 手动「重新 AI 审核此图」

```mermaid
sequenceDiagram
    autonumber
    actor U as 复核人员
    participant DP as DetailPanel
    participant App as App.tsx
    participant AI as lib/ai
    participant MT as matchAiQuotes / matchAiFindings / mergeAiResults
    participant AU as lib/audit

    U->>DP: 点击「重新 AI 审核此图」
    DP->>App: onAiReview()
    App->>App: 校验 url / width / height（不通过 → toast「该图片未通过校验，无法审核」）
    App->>App: 若 running 或 manualAiId → toast「AI 审核进行中，请稍候」
    App->>App: ensureAiReady()（未配 Key → toast + 打开设置弹窗，终止）
    App->>App: manualAiId=id；ai={status:'running'}；new AbortController()
    App->>AI: runAiAssist({url,width,height,settings,rules,signal})
    alt ok
        AI-->>App: ai
        App->>MT: matchAiQuotes / matchAiFindings
        MT-->>App: aiQuotes / direct
        App->>MT: mergeAiResults([], aiQuotes, direct)
        MT-->>App: merged
        App->>AU: deriveStatusFromAi(ai, merged)
        AU-->>App: status
        App->>App: 若图片已被移除 → 丢弃结果
        App->>App: updateItem({ai, matches: merged, status, error: aiStatusError(ai, status)})
        App-->>U: toast「AI 审核完成：直接识别 Y 处，转写 N 行」/「未发现直接识别问题（转写 N 行）」
    else cancelled
        App->>App: updateItem({ai:{status:'cancelled', model}})
    else error
        App->>App: updateItem({ai, status:'failed', error: ai.error})
        App-->>U: toast(ai.error)
    end
    App->>App: finally: manualAiAbortRef=null；manualAiId=null
```

### 4.3 规则沉淀 → 立即复验（基于 `ai.quotes`，不重新请求 AI）

```mermaid
sequenceDiagram
    autonumber
    actor U as 合规负责人
    participant DP as DetailPanel
    participant RD as AiRuleDialog
    participant App as App.tsx
    participant RS as lib/ruleSuggestion
    participant MT as lib/ai(matchAiQuotes / mergeAiResults)
    participant AU as lib/audit

    U->>DP: 点击 finding / ai-direct 卡片「沉淀为规则」
    DP->>App: onSinkFinding / onSinkHit
    App->>RS: buildRuleDraftFromFinding / buildRuleDraftFromHit
    App->>RD: setRuleDraft(draft)
    U->>RD: 确认
    RD->>App: onConfirm(draft)
    App->>RS: upsertRuleFromDraft(rules, draft)
    alt action === 'unchanged'
        RS-->>App: {action:'unchanged'}
        App-->>U: toast「规则库已包含该表述（…），无需重复添加」（不复验、不写库）
    else added / updated
        RS-->>App: {rules, rule, message}
        App->>App: rulesRef/setRules 更新（useEffect 落盘 tushan.rules.v1）
        alt item.ai 缺失或 ai.quotes 为空
            App-->>U: toast(`${message}；该图片无 AI 转写文本可复验，后续审核将使用新规则`)
        else 有转写文本
            App->>RS: rematchItemWithRules(item, result.rules)
            RS->>MT: matchAiQuotes(item.ai, w, h, newRules)
            MT-->>RS: 新转写命中（origin:'ai'）
            RS->>MT: mergeAiResults([], 新转写命中, 现有 ai-direct 命中)
            MT-->>RS: merged（同处 direct 被吸收，风险档取更高）
            RS->>AU: deriveStatusFromAi(item.ai, merged)
            AU-->>RS: status
            RS-->>App: {item: next, transcriptHitsBefore, transcriptHitsAfter, absorbedDirect, changed}
            App->>App: changed → 写回 items（并清空 activeHitId）
            alt delta > 0
                App-->>U: toast(`${message}；当前图片 AI 转写文本已命中 +N 处，判定更新为「违规/疑似」`)
            else delta === 0
                App-->>U: toast(`${message}；当前图片 AI 转写文本未命中该表述，后续审核会使用新规则`)
            end
        end
    end
```

### 4.4 数据出境 / 费用二次确认（P1-7）

```mermaid
sequenceDiagram
    participant U as 运营
    participant App as App.tsx
    participant DLG as 内联 MUI Dialog
    U->>App: 点击「开始审核」（targets.length >= 10）
    App->>App: aiBatchConfirmedRef.current === false ?
    App->>DLG: setBatchConfirm({open:true, count:N})
    U->>DLG: 继续 / 取消
    DLG-->>App: resolve(true/false)
    alt true
        App->>App: aiBatchConfirmedRef.current = true（会话级，不落盘）
        App->>App: 进入审核主流程
    else false
        App->>App: return（不进入审核）
    end
```

---

## 5. 任务列表（12 个原子任务，按实现顺序）

> 依赖关系为**真实编译/行为依赖**；T02–T09 期间 `tsc` 可能报错（`ImageItem.ocr` 已删而组件未改完），属预期中间态，T12 收口。禁止为了「让中间态编译通过」而保留死字段。

### T01 · 依赖、静态资源与项目元信息清理
- **涉及文件**：`package.json`、`package-lock.json`、`public/tessdata/*`、`public/tesseract/*`、`public/tesseract-core/*`、`.gitignore`、`vite.config.ts`（注释）、`index.html`、`scripts/e2e-ocr.mjs`、`qa/legacy-v16/**` + `qa/legacy-v16/README.md`
- **依赖**：无
- **优先级**：P0
- **验收点**：
  1. `package.json` / `package-lock.json` 中无 `tesseract.js`、`@tesseract.js-data/*`（`grep -c tesseract package-lock.json` = 0）；
  2. `public/` 下无 `tessdata` / `tesseract` / `tesseract-core`；
  3. `qa/` 根下不再有会必然失败的 `.mjs` / `.qa.test.ts`（全部移入 `qa/legacy-v16/`，`qa/vitest.qa.config.ts` 若一并归档则在 README 说明重建方式）；
  4. `index.html` 的 `meta description` 不再出现「本地 OCR」「图片不上传」；
  5. `npx vite build` 的产物 `dist/` 中无 `traineddata` / `worker.min.js` / `tesseract-core*`（此步可在 T12 复核）。

### T02 · 领域模型 + AI 设置 v3 + `loadImageElement` 迁移
- **涉及文件**：`src/lib/types.ts`、`src/lib/aiSettings.ts`、`src/lib/ai.ts`、`src/lib/files.ts`
- **依赖**：T01
- **优先级**：P0
- **验收点**：
  1. `ImageItem` 无 `ocr` / `ocrMs`；`AiTrigger` 类型删除；`AiAssistResult` 无 `trigger`；`HitOrigin = 'ai' | 'ai-direct'`；`OcrResult` 注释标注「文本证据模型」；
  2. `ai.ts` 无 `shouldTriggerAi` / `AiTriggerInput` / `AI_LOW_CONFIDENCE_THRESHOLD`，`runAiAssist` 入参与返回值无 `trigger`，新增 `AI_BATCH_CONFIRM_THRESHOLD = 10`；不再 import `hitIsDefinite`；
  3. `aiSettings.ts`：`AiSettings` 5 字段、`AI_SETTINGS_STORAGE_VERSION = 3`、`isAiReady` 只看 `apiKey`、`normalizeAiSettings` 静默丢弃未知字段、`loadAiSettings` 对 v1/v2 载荷回写 `version: 3` 且保留 Key；
  4. `files.ts` 导出 `loadImageElement`（行为与 `ocr.ts` 版一致：失败抛 `Error('图片解码失败')`）；
  5. 此时 `src/lib/ocr.ts` / `ocrErrors.ts` **仍存在**（等 T06 一起删，避免中途 `App.tsx` 引用断裂无法比对）。

### T03 · 判定口径单一入口（`audit.ts`）
- **涉及文件**：`src/lib/audit.ts`
- **依赖**：T02
- **优先级**：P0
- **验收点**：
  1. 导出 `hitRiskTier` / `deriveStatusFromAi` / `describeVerdict` / `aiStatusError` / `AI_UNREADABLE_MESSAGE` / `RISK_TIER_*` / `HIT_LOW_CONFIDENCE_THRESHOLD`；
  2. `deriveStatus` 已删除（全仓无调用点，除 T10 待改的测试与 T06 待改的 App）；
  3. `hitCertaintyLabel` 四种文案正确；`hitIsDefinite` 只对 `origin==='ai' && exact && !lowConfidence` 返回 true；
  4. `STATUS_LABEL.processing = '审核中'`、`STATUS_LABEL.failed = '审核失败'`、`FINAL_LABEL.failed = '审核失败'`；
  5. `computeReviewSummary` 的 `aiHits` = 全部命中数、`aiDirectHits` = direct 数、`fuzzyHits` = `!hitIsDefinite`；
  6. 函数全为纯函数，不 import `ai.ts`（避免与 `ai.ts → audit.ts` 形成循环依赖）。

### T04 · 规则沉淀复验改用 `ai.quotes`
- **涉及文件**：`src/lib/ruleSuggestion.ts`
- **依赖**：T03
- **优先级**：P0
- **验收点**：
  1. `rematchItemWithRules` 不再读 `item.ocr`、不再直调 `matchOcr`，改用 `matchAiQuotes(item.ai, w, h, rules)`；
  2. 状态经 `deriveStatusFromAi(item.ai, merged)`；返回字段为 `transcriptHitsBefore/After`、`absorbedDirect`、`changed`；
  3. 无 `ai` 或无 `quotes` → 原样返回、`changed=false`、前后计数 0；
  4. 新命中 `origin==='ai'`、`hit.origin` 不再是 `undefined`；同处 `ai-direct` 被吸收后风险档取更高；
  5. `buildRuleDraftFromFinding` / `buildRuleDraftFromHit` / `upsertRuleFromDraft` / `validateRuleDraft` / `findFindingForHit` **完全不动**。

### T05 · 导出与统计字段改造
- **涉及文件**：`src/lib/export.ts`
- **依赖**：T03
- **优先级**：P0
- **验收点**：
  1. 总览 17 列：`[10]='审核耗时(ms)'`（值 `item.ai?.ms ?? ''`）、`[12]='AI 转写文本'`（`quotes[].text` 以 ` / ` 连接，超 2000 截断加 `…`）、`[16]='AI 审核'`；
  2. 命中明细 28 列：`[12]='转写上下文'`；`originLabel` 只有 `AI 转写（位置为 AI 估算）` / `AI 直接识别（位置为 AI 估算）`；
  3. JSON 无 `ocrMs/ocrConfidence/ocrText/ocrWords` 与 `ai.trigger`，新增 `schemaVersion: 2`，`hits[].origin` 缺省 `'ai'`，`ai.quotes` 完整保留；
  4. 报告信息：`审核失败` / `AI 审核图片数` / `AI 审核失败` / `AI 审核命中` / `AI 直接识别命中` / `AI 灰度提醒` + 3 行 tokens + **v17 版「说明」**；
  5. XLSX「AI 审核意见」18 列与「规则库」10 列不变。

### T06 · 审核调度重写（`App.tsx`）+ 删除 OCR 模块
- **涉及文件**：`src/App.tsx`、删除 `src/lib/ocr.ts`、`src/lib/ocrErrors.ts`
- **依赖**：T02、T03、T04
- **优先级**：P0
- **验收点**：
  1. `App.tsx` 中零出现 `tesseract` / `createOcrWorker` / `preprocessImage` / `buildOcrResult` / `translateOcrStatus` / `OcrCancelledError` / `isOcrCancelledError` / `terminateGracefully` / `cancelSignal` / `bootAbortRef` / `shouldTriggerAi` / `AiTrigger` / `ocr` / `ocrMs`；
  2. `unhandledrejection` 的 `postMessage` 噪声兜底 useEffect 已删除；
  3. `ensureAiReady()` 在 `startAudit` / `handleAiReview` / `handleDemo` 三处前置（`startSingle` 经 `startAudit` 覆盖），未配 Key → toast + `setAiOpen(true)` + 不进入审核；
  4. `startAudit` 单链路：`runAiAssist` → `matchAiQuotes` + `matchAiFindings` → `mergeAiResults([], …)` → `deriveStatusFromAi`，**状态只此一处推导**；
  5. 取消只 `aiRunAbortRef.abort()`，顶栏立即复位；`runId` 令牌保留；
  6. `handleConfirmRuleDraft` 用 `item.ai?.quotes?.length` 判断是否可复验，三条 toast 文案与 PRD §9.3 一致；
  7. 批量确认 Dialog（≥10 张、会话内一次）；`handleSaveAiSettings` toast「AI 设置已保存」；
  8. `npx tsc -b` 此时仅剩组件/测试相关报错（T07–T10 收口）。

### T07 · 顶栏与 AI 设置弹窗
- **涉及文件**：`src/components/TopBar.tsx`、`src/components/AiSettingsDialog.tsx`、`src/App.tsx`（props 传参）
- **依赖**：T02（+ T06 的 `allDone` 计算）
- **优先级**：P0
- **验收点**：
  1. 隐私徽标恒为琥珀色「所有图片都会发送至 DeepSeek AI 审核（数据出境）」，`title` 说明数据出境与 token 费用；无「图片不上传」「本地 OCR」分支；
  2. 按钮「AI 设置」，状态文案「待配置 Key」（警示色）/「已就绪」；
  3. 并发 label「AI 并发」；导出菜单无「含 OCR 全文」；
  4. `allDone` 时「开始审核」tooltip 追加「将重新发送 AI 请求（产生 token 费用）」；
  5. 弹窗无「启用」「所有图片都走 AI 主审」开关与触发策略说明；未配 Key 顶部警告条；「使用前请知悉」按 §6.3 文案；保存按钮「保存」。

### T08 · 详情面板（结论区 + 转写文本 Tab）
- **涉及文件**：`src/components/DetailPanel.tsx`
- **依赖**：T03
- **优先级**：P0
- **验收点**：
  1. 三 Tab：`命中详情` / `转写文本`（badge = `ai.quotes.length`）/ `AI 审核意见`；
  2. 结论区 `verdictText = describeVerdict(item)`，删掉旧的分支拼接、`页面置信度`、「N 处 AI 识图疑似命中」；
  3. 转写 Tab：数据源 `ai.quotes`，逐行 + 置信度 + 艺术字标记 + 「未定位」；高亮复用 `hitByWord`；工具条 `AI 转写 N 行 · 平均置信度 X`；「复制全文」= `quotes[].text` 以 `\n` 连接；空态「尚无转写文本」；`readable==='unreadable'` 时说明原因；
  4. 删 `AI_TRIGGER_LABEL` 与所有「触发原因 / 触发：…」展示；
  5. 命中卡片 `OCR 置信度` → `转写置信度`；按钮「重新 AI 审核此图」；底部提示改新口径；空态文案去 OCR；
  6. 组件内零出现 `item.ocr` / `AiTrigger`。

### T09 · 预览区 / 空状态 / 统计 / 规则弹窗文案
- **涉及文件**：`src/components/PreviewStage.tsx`、`src/components/EmptyState.tsx`、`src/components/StatsBar.tsx`、`src/components/AiRuleDialog.tsx`、`src/components/RulesDialog.tsx`（1 行）、`src/lib/demoImages.ts`（2 行注释）
- **依赖**：T02、T03
- **优先级**：P1
- **验收点**：
  1. `PreviewStage`：「显示转写框」（`ai.quotes`，`bbox.w<=0||bbox.h<=0` 跳过）；副信息 `AI {formatDuration(ai.ms)} · 转写 N 行`；「审核失败」；「重新 AI 审核」；无 `OCR xx ms` / 页面置信度 / OCR 阶段百分比；
  2. `EmptyState`：首屏文案与卖点卡按 PRD P1-5；无「图片不会离开这台电脑」「全流程本地处理」；
  3. `StatsBar`：「审核失败」；「待复核」hint 追加 `AI 累计 X tokens`（X>0 时）；
  4. `AiRuleDialog`：标题/说明/toast 文案按 §6.5；字段与校验未变；
  5. `RulesDialog` 正则提示改「回退转写原文」。

### T10 · 单元测试改造
- **涉及文件**：`src/lib/__tests__/audit.test.ts`、`aiSettings.test.ts`、`export.test.ts`、`ruleSuggestion.test.ts`、`ai.test.ts`、`matcher.test.ts`
- **依赖**：T03、T04、T05
- **优先级**：P0
- **验收点**：见 §7.1（`npm run test` 全绿，用例数与 README 一致）。

### T11 · README 全量同步 + 升级说明
- **涉及文件**：`README.md`
- **依赖**：T06、T07、T08、T09、T10（行为与用例数确定后再写）
- **优先级**：P0
- **验收点**：
  1. 全文零出现「本地处理，图片不上传」「零外部请求」「tesseract」「OCR 全文 / OCR 词框 / OCR 置信度」；
  2. 首段定位改为「图片会发送至 DeepSeek AI 审核（数据出境）」；
  3. 「AI 识图兜底」+「方案 A」两章合并为「AI 审核链路」一章（含触发=全量、判定口径 §7.3/§7.4、转写复核、错误码、隐私与数据出境、成本）；
  4. 目录结构、功能总览、导出（17/28 列名）、测试章节（用例数）、已知限制、隐私章节全量同步；
  5. 新增「升级说明（v16 → v17）」：设置 v3 迁移、`enabled/always` 消失、判定口径变化（AI 命中不再恒疑似）、导出字段差异（含 `schemaVersion: 2`）、无离线路径。

### T12 · 构建 / 测试 / 残留清理收口
- **涉及文件**：全仓（只做清理与验证，不改设计）
- **依赖**：T01–T11
- **优先级**：P0
- **验收点**：
  1. `npx tsc -b && npx vite build` 通过；`npm run test` 全绿；
  2. `grep -rn "tesseract\|ocrErrors\|createOcrWorker\|shouldTriggerAi\|AI_LOW_CONFIDENCE_THRESHOLD\|deriveStatus(" src/` 零命中（`matcher.ts` / `demoImages.ts` 注释除外，逐条确认）；
  3. `grep -rn "\.ocr\b\|ocrMs\|ai\.trigger\|\.trigger\b" src/` 零命中；
  4. `dist/` 无 `traineddata` / `worker.min.js` / `tesseract-core*`；记录 `dist/` 体积前后对比（PRD §13 性能）；
  5. `README.md` 用例数与 `npm run test` 输出一致；
  6. 手工过一遍 PRD §14 主链路 checklist（无 Key 拦截、真值表关键行、取消复位、人工复核、导出 17/28 列）。

---

## 6. 共享知识 / 跨文件约定

### 6.1 常量命名（禁止各处硬编码）

| 常量 | 位置 | 值 | 用途 |
| --- | --- | --- | --- |
| `RISK_TIER_VIOLATION` | `audit.ts` | 3 | 命中档 ≥3 → 违规 |
| `RISK_TIER_SUSPECTED_MIN` | `audit.ts` | 1 | 命中档 ≥1 → 疑似 |
| `RISK_TIER_LOW_CONFIDENCE_CAP` | `audit.ts` | 2 | 低置信度转写命中封顶中档 |
| `HIT_LOW_CONFIDENCE_THRESHOLD` | `audit.ts`（= `matcher.LOW_CONFIDENCE_THRESHOLD`） | 55 | 判定与展示共用同一阈值 |
| `AI_UNREADABLE_MESSAGE` | `audit.ts` | 见 §6.4 | 不可读 → failed 的 `item.error` |
| `AI_BATCH_CONFIRM_THRESHOLD` | `ai.ts` | 10 | 待审 ≥ N 张二次确认 |
| `OVERVIEW_TRANSCRIPT_MAX_CHARS` | `export.ts` | 2000 | 总览「AI 转写文本」截断 |
| `AI_SETTINGS_STORAGE_VERSION` | `aiSettings.ts` | 3 | 设置载荷版本 |

### 6.2 状态 / 标签文案（唯一来源：`audit.ts`）

| 项 | v16 | v17 |
| --- | --- | --- |
| `STATUS_LABEL.processing` | 识别中 | **审核中** |
| `STATUS_LABEL.failed` | 识别失败 | **审核失败** |
| `STATUS_LABEL.pending / violation / suspected / passed` | 待审核 / 违规 / 疑似 / 通过 | 不变 |
| `FINAL_LABEL.failed` | 识别失败 | **审核失败** |
| `FINAL_LABEL.pending / violation / suspected / passed` | 待审核 / 违规 / 疑似 / 通过 | 不变 |
| `HUMAN_REVIEW_LABEL` | 未复核 / 已确认违规 / 已标记误报 | 不变 |
| `AI_RISK_LEVEL_LABEL` / `AI_RISK_TYPE_LABEL` / `AI_CONCLUSION_LABEL` | — | 不变 |

### 6.3 `AiSettingsDialog`「使用前请知悉」文案（P1-1，逐条）

1. **所有审核图片都会发送至 DeepSeek**：图片会压缩为 JPEG（最长边 ≤1280、质量 0.86）并以 base64 发送至 `{Base URL}/chat/completions`，属于**数据出境**，请按公司数据安全要求评估后再使用；
2. **AI 是唯一审核引擎**：每张图片 = 1 次请求（失败最多重试 2 次），`max_tokens: 12288`，批量审核会持续产生 token 费用（用量见详情面板与导出报告）；请求通常数秒到数十秒，单张 90s 超时；
3. **判定口径**：AI 判定风险等级为红线/高 → 违规，中/低 → 疑似，合规且无风险发现 → 通过；AI 转写文本会再经本地规则库复核，低置信度（<55）命中按疑似处理；AI 可能误判或漏判，**最终以人工复核为准**；
4. **API Key 只保存在本机浏览器**（localStorage / sessionStorage），不写入任何导出文件、不发送到 DeepSeek 以外的地址；公用电脑请关闭「记住 API Key」。

### 6.4 结论区 verdict 文案模板（`describeVerdict`，逐行对应 PRD §7.4）

| 场景 | 文案 |
| --- | --- |
| `pending`（`ai.status==='cancelled'`） | `已取消，未完成审核` |
| `pending`（无 ai） | `尚未审核，点击下方按钮开始。` |
| `processing` | `AI 审核中…` |
| `failed` | `item.error ?? 'AI 审核失败'`（不可读 → `AI 未能读出图片文字（readable=unreadable），请人工复核该图片`） |
| `passed` + `readable==='partial'` | `AI 审核通过（部分文字可读，未发现风险）` |
| `passed` + 灰度 k>0 | `AI 审核通过（另有 k 项灰度提醒，可保留需补备注）` |
| `passed` 默认 | `AI 审核通过：未发现违规风险（转写 N 行）` |
| `violation` + hits=0（未定位） | `AI 判定红线必改（未定位到具体表述），请人工复核` |
| `violation` + 含 `ai-direct` | `AI 判定红线必改（红线/高）：N 处命中 · 规则命中 X 处 / AI 直接识别 Y 处` |
| `violation` + 全转写命中 | `N 处命中 · 最高风险「{红线\|高}」（AI 转写经规则库复核）` |
| `suspected` + hits=0（未定位） | `AI 判定有风险（中/低），未定位到具体表述，请人工复核` |
| `suspected` + 全低置信度 | `N 处疑似命中（AI 转写·低置信度），建议人工复核` |
| `suspected` + 含 `ai-direct` | `AI 判定有风险（中/低）：N 处命中，建议人工复核` |
| `suspected` 默认（全转写） | `N 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核` |

> 最高风险标签取 `hits` 中 `hitRiskTier` 最大者：4→红线 / 3→高 / 2→中 / 1→低。`N` = `matches.length`，`X` = `origin==='ai'` 数，`Y` = `origin==='ai-direct'` 数。

### 6.5 toast / 弹窗文案（统一，勿自创）

| 触发 | 文案 | 级别 |
| --- | --- | --- |
| 未配 Key（所有审核入口） | `请先在 AI 设置中配置 DeepSeek API Key` + 打开设置弹窗 | warning |
| 队列无有效图片 | `队列中没有可审核的图片` | info |
| 无启用规则 | `当前没有启用的规则，AI 仍会按 A–H 判定口径判断，ruleIds 返回 []` | warning |
| 批量确认（≥10） | `本次将发送 N 张图片至 DeepSeek AI 审核（数据出境，将产生 token 费用），是否继续？` | 对话框 |
| 审核中再点 | `正在审核中，请等待当前批次结束或取消审核` | warning |
| 手动审核中再点 | `AI 审核进行中，请稍候` | warning |
| 图片未通过校验 | `该图片未通过校验，无法审核；请移除后重新添加` | warning |
| 设置已保存 | `AI 设置已保存` | success |
| 批量完成 | `审核完成：共 N/N 张` | success |
| 批量取消 | `已取消审核，已完成 X/N 张` | info |
| 单张成功（有 direct） | `AI 审核完成：直接识别 Y 处，转写 N 行` | success |
| 单张成功（无 direct） | `AI 审核完成：未发现直接识别问题（转写 N 行）` | success |
| 单张失败 | `ai.error`（中文原因） | error |
| 沉淀：重复 | `规则库已包含该表述（「xxx」），无需重复添加` | info |
| 沉淀：命中增加 | `{base}；当前图片 AI 转写文本已命中 +N 处，判定更新为「{STATUS_LABEL[status]}」` | success |
| 沉淀：未命中 | `{base}；当前图片 AI 转写文本未命中该表述，后续审核会使用新规则` | success |
| 沉淀：无转写文本 | `{base}；该图片无 AI 转写文本可复验，后续审核将使用新规则` | success |
| 沉淀按钮 `title`（DetailPanel + AiRuleDialog） | `把这条 AI 发现加入规则库，后续 AI 转写读到相同表述即可由规则库直接命中，无需再次判读` | — |
| `AiRuleDialog` 底部说明 | `新规则来源记为「自建」并写入本机规则库（tushan.rules.v1）；规则匹配依赖 AI 转写的文字，可能因转写错字或漏字而漏命中，可改用 * 通配提高召回。` | — |

### 6.6 导出列名 / 取值（与 PRD §12 一一对应）

| 位置 | v17 列名 | 取值 |
| --- | --- | --- |
| 总览 #11 | `审核耗时(ms)` | `item.ai?.ms ?? ''` |
| 总览 #13 | `AI 转写文本` | `(item.ai?.quotes ?? []).map(q=>q.text).join(' / ')`，`truncate(…, OVERVIEW_TRANSCRIPT_MAX_CHARS)` |
| 总览 #17 | `AI 审核` | `红线必改（直接识别 1 处 · 灰度 1 项 · 转写 8 行）` / `有风险（…）` / `合规（…）`；失败 / 未执行 / 进行中 / 已取消沿用原文案 |
| 命中明细 #13 | `转写上下文` | `hit.context` |
| 命中明细 #25 | `命中来源` | 仅 `AI 转写（位置为 AI 估算）` / `AI 直接识别（位置为 AI 估算）` |
| 命中明细 #9 | `确定/疑似` | `确定（AI 转写）` / `疑似（AI 转写）` / `疑似（AI 转写·低置信度）` / `AI 判定（红线\|高\|中\|低）` |
| 报告信息 | 行名 | `审核失败`、`AI 审核图片数`、`AI 审核失败`、`AI 审核命中`、`AI 直接识别命中`、`AI 灰度提醒`、`AI 输入/输出/累计 tokens` |
| 报告信息「说明」 | — | `人工复核结论优先于机器判定。AI 为唯一审核引擎：AI 判定风险等级为红线/高 → 违规，中/低 → 疑似，合规且无风险发现 → 通过；灰度提醒只提醒、不生成命中、不影响状态；转写文本经本地规则引擎复核，低置信度（< 55）命中按疑似处理。AI 结论可能存在误判与漏判，请人工复核确认。` |

### 6.7 其他跨文件约定

- **状态推导只允许出现在 `deriveStatusFromAi` 一处**：`App.tsx` / `ruleSuggestion.ts` / 测试都只调用它，**禁止**在任何调用点写 `if (hits.length) …` 之类的临时判断。
- **`origin` 取值只剩两种**：任何地方 `hit.origin === 'ocr'` 的比较一律删除；读 `origin` 时用 `hit.origin ?? 'ai'`。
- **`item.ai.ms` 是唯一耗时来源**；`item.ai.quotes` 是唯一文本证据来源；`item.ai.usage` 是唯一 token 来源。
- **`ai.overall` 可能为 undefined**（解析失败兜底）：访问一律 `ai?.overall?.xxx`，不要假设存在。
- **灰度 finding**：不进 `item.matches`、不计入命中数、不影响状态，只进 `ai.findings` 与统计 `aiGrayFindings`。
- **命名**：不再新增带 `ocr` 字样的标识符/类名/变量名（`OcrResult` / `OcrWord` / `OcrLine` / `matchOcr` / `buildAiOcr` 是**保留的历史命名**，属于证据模型，不要重命名；`.ocr-*` CSS 类保留）。
- **CSS**：全部复用现有 `src/index.css` 的 `.ocr-*` / `.ai-*` / `.detail-*` 类，**不新增样式文件、不引入新 UI 库**；新增的只有批量确认 Dialog 用 MUI `Dialog` 默认样式 + 现有 `btn` 类。

---

## 7. 测试策略与迁移清单

### 7.1 单元测试（`npm run test`，`vite.config.ts` 只跑 `src/**/*.test.ts`）

| 文件 | 动作 | 具体做法 |
| --- | --- | --- |
| `audit.test.ts` | **重写**（11 → 约 40 例） | ① `hitRiskTier`：direct 红线→4 / 高→3 / 中→2 / 低→1；转写 `severity` 高→3 / 中→2 / 低→1；同处合并（severity 中 + aiRiskLevel 红线）→4；低置信度转写 `severity` 高 → **2**（封顶）；低置信度 direct 红线 → 仍 4（封顶只作用于 `origin==='ai'`）；`origin` 缺省按 `'ai'`；`aiRiskLevel: 'gray'` 不抬档。② `deriveStatusFromAi`：**PRD §7.4 真值表 19 行逐行 1 个用例**（用 helper `makeAi(overall, findings, {readable, status})` + `makeHit` 构造）；特别断言 #11 `readable=unreadable` + 无命中 + 合规 → `failed`；#8/#9 未定位红线 → `violation`；#4 低置信度高 → `suspected`；#18/#19 人工复核不改变机器状态（由 `finalConclusion` 覆盖）。③ `describeVerdict`：§6.4 表格 14 行逐条断言（含 `N`/`X`/`Y`/k 数字）。④ `hitCertaintyLabel` 四种取值 + `hitIsDefinite` 收窄（direct 恒 false、ai exact 非低置信 true）。⑤ `STATUS_LABEL` / `FINAL_LABEL` 文案。⑥ `computeReviewSummary`：`aiHits` = 全部命中、`aiDirectHits`、`fuzzyHits = !hitIsDefinite`、tokens 三项（fixture 去掉 `trigger`）。⑦ `finalConclusion` / `matchesFilter` / `highestSeverity` / `summarizeHitTerms` 保留（fixture 去掉 `ocr`/`trigger`）。⑧ 端到端：`buildDocFromText` + `matchRules` → `deriveStatusFromAi(undefined, hits)` 仍判违规（替代原 `deriveStatus` 用例） |
| `aiSettings.test.ts` | **修改**（21 → 约 18 例） | 默认值（5 字段、`version=3`、无 `enabled`/`always` 断言）；`normalizeAiSettings` 丢弃 `enabled`/`always`（传入 `{enabled:true, always:false}` 返回对象 `not.toHaveProperty`）；**v1 载荷**（`{version:1, enabled:true, always:false, …}` + 已存 Key）→ 加载后为 v3 载荷、无两字段、Key 仍在、`isAiReady === true`；**v2 载荷**（`{version:2, enabled:false, always:true}`）→ 同上；无 `version` 字段 → 迁移；已是 v3 → **不重复回写**（`setItem` 调用次数断言）；损坏 JSON / `rules` 非对象 / 存储抛错 → 回退默认不抛错；`rememberKey` 切换两侧存储；空 Key 清两侧；`isAiReady`：有 Key 即 true（与 `enabled` 无关） |
| `export.test.ts` | **修改**（12 → 约 18 例） | 总览 17 列：`headers[10]==='审核耗时(ms)'`、`headers[12]==='AI 转写文本'`、`headers[16]==='AI 审核'`；取值断言（`ai.ms`、quotes 以 ` / ` 连接、超 2000 截断加 `…`、无 ai 时为空）；命中明细 28 列 + `headers[12]==='转写上下文'`；`originLabel` 只有 2 种取值（原 `'OCR'` 断言删除）；`hitCertaintyLabel` 新标签；JSON 无 `ocrMs/ocrConfidence/ocrText/ocrWords`、`ai` 无 `trigger`、有 `schemaVersion: 2`、`hits[0].origin==='ai'`、`ai.quotes` 完整；`summary.aiHits` 口径；`buildAiOpinionRows` 18 列不变；`exportXlsx` 5 sheet + 报告信息行名与**v17 说明**；`ruleLibrary` 断言保留 |
| `ruleSuggestion.test.ts` | **修改**（63 例中约 12 例涉及 rematch） | 新增 `makeAiWithQuotes(text)` helper（`{status:'ok', quotes:[{text, bbox:{x:10,y:10,w:400,h:60}, confidence:92, stylized:false}], findings:[…]}`）替代 `makeOcr`；`rematchItemWithRules` 用例：`ocrHitsBefore/After` → `transcriptHitsBefore/After`；`hit.origin` 期望由 `undefined` 改为 `'ai'`；`hit.certainty` 仍 `'exact'`；`definite` 期望改为 `false`；状态期望不变（新规则 `severity:'high'` → tier 3 → `violation`）；「无 OCR 文本」用例改为「无 `ai` / `quotes` 为空」；保留 `humanReview` / `ai` / `error` 字段断言（去掉 `ocr` / `ocrMs`）；`buildRuleDraftFromFinding` / `buildRuleDraftFromHit` / `upsertRuleFromDraft` / `validateRuleDraft` / `findFindingForHit` **用例零改动** |
| `ai.test.ts` | **修改**（102 例中删约 10 例） | 删 `shouldTriggerAi` 整个 describe（约 30 行）+ 常量断言 `AI_LOW_CONFIDENCE_THRESHOLD`；`runAiAssist` / `requestAiExtraction` 用例里的 `trigger` 入参与断言（8 处）删除；新增 `AI_BATCH_CONFIRM_THRESHOLD === 10` 断言；其余（`AI_SYSTEM_PROMPT`、`buildRulesPrompt`、`resolveAiModel`、`buildAiRequestBody`、`parseAiExtraction`、`buildAiOcr`、`matchAiQuotes`、`matchAiFindings`、`mergeHits`、`mergeAiResults`、`extractAiContent`、`mapAiHttpError`、`requestAiVision`、`requestAiExtraction`、`parseAiUsage`、`runAiAssist`）**全部保留** |
| `matcher.test.ts` | **修改**（3–4 处） | 该文件用的是本地 `makeOcr` fixture（**不依赖 `buildOcrResult`**，与 PRD §17.1 的描述略有出入，实际无需换 fixture）；只需把 `import { deriveStatus } from '../audit'` 改为 `deriveStatusFromAi`，调用改 `deriveStatusFromAi(undefined, hits)`，并核对 4 处期望值（`suspected` / `violation` / `passed`） |
| `ocrErrors.test.ts` | **删除** | 6 个用例随引擎删除 |
| `exceptions.test.ts` / `rules.test.ts` / `rules-v12.test.ts` / `storage.test.ts` / `utils.test.ts` / `regexSafety.test.ts` / `files.test.ts` | **不改** | 与 OCR / AI 口径无关。`files.test.ts` **不新增** `loadImageElement` 用例（vitest 环境是 `node`，无 `Image` 构造器），改由 T12 手工验证 |

### 7.2 真值表 19 行的用例映射（`audit.test.ts` 必写）

| # | 构造 | 期望 `deriveStatusFromAi` | 期望 `describeVerdict` 关键片段 |
| --- | --- | --- | --- |
| 1 | ok / compliant+none / 无 finding / 无命中 | passed | `AI 审核通过：未发现违规风险（转写 N 行）` |
| 2 | ok / compliant / 转写命中 severity 中 | suspected | `AI 转写经规则库复核，中/低风险` |
| 3 | ok / compliant / 转写命中 severity 高 | violation | `最高风险「高」（AI 转写经规则库复核）` |
| 4 | ok / compliant / 转写命中 severity 高 + `lowConfidence:true` | suspected | `AI 转写·低置信度` |
| 5 | ok / compliant / 1 条 gray finding | passed | `另有 1 项灰度提醒` |
| 6 | ok / risky+medium / 1 条 direct | suspected | `AI 判定有风险（中/低）：1 处命中` |
| 7 | ok / risky+medium / 0 direct（quote 空） | suspected | `未定位到具体表述` |
| 8 | ok / redline+redline / direct 1 + 转写 1 | violation | `规则命中 1 处 / AI 直接识别 1 处` |
| 9 | ok / redline+high / 0 direct | violation | `未定位到具体表述` |
| 10 | ok / risky / direct 中 + 转写高 | violation | 取最高档 |
| 11 | ok / compliant / 0 命中 / `readable:'unreadable'` | failed | `readable=unreadable` |
| 12 | ok / compliant / 0 命中 / `readable:'partial'` | passed | `部分文字可读，未发现风险` |
| 13 | error | failed | `ai.error` |
| 14 | cancelled | pending | `已取消，未完成审核` |
| 15 | skipped | pending | （新架构不再产生，仅类型兼容） |
| 16 | running | processing | `AI 审核中…` |
| 17 | 无 ai + 文件校验失败 | （由入队直接置 failed，不调用本函数） | 由 `item.error` 直出 |
| 18 | 任意 + `humanReview:'confirmed'` | 机器状态不变 | `finalConclusion === 'violation'` |
| 19 | 任意 + `humanReview:'false_positive'` | 机器状态不变 | `finalConclusion === 'passed'` |

### 7.3 手工 / 冒烟验收（T12，PRD §14 checklist 的最小集）

1. 未配 Key：点「开始审核」「单张审核」「重新 AI 审核此图」「生成演示图片并一键体验」→ 均 toast + 打开设置弹窗，队列状态零变化，演示图不生成；
2. 配 Key 后演示图：每张 1 次请求；状态从 待审核 → 审核中 → 违规/疑似/通过/审核失败；取消后顶栏立即复位、已完成结果保留；
3. 转写 Tab 高亮与命中一致；预览「显示转写框」有效（全 0 框不绘制）；
4. 人工复核（确认/误报/撤销）不影响机器状态；
5. 导出：CSV 总览 17 列 / 命中明细 28 列 / JSON 无 4 个 ocr 字段与 `ai.trigger` / XLSX 5 sheet + v17 说明；
6. localStorage 预置 v1 / v2 载荷 + 已存 Key → 加载后 v3、无 `enabled`/`always`、可直接审核；
7. 控制台零 error。

### 7.4 `qa/` 处置（明确、可执行）

- `qa/*.mjs`（`verify.mjs` 4051 行、`verify-ai.mjs` 1781 行、`verify-ai-always.mjs`、`verify-rule-sink.mjs`、`verify-paste.mjs`、`regress.mjs`、`repro-cancel-stuck.mjs`、`make-fixtures.mjs`、`capture-legacy-v1.mjs`）、`qa/*.qa.test.ts`（`engine` / `ai-fallback` / `ai-always` / `rule-sink` / `paste` / `rules` / `regulatory-v12`）、`qa/vitest.qa.config.ts`、`qa/fixtures`、`qa/downloads`、`qa/shots`、`qa/logs` → **整体移入 `qa/legacy-v16/`**，内容一字不改，另加 `qa/legacy-v16/README.md` 说明：
  - 依赖已移除的本地 OCR（`data-testid` / OCR 词框 / `OCR 全文` Tab）与 v16 判定口径（AI 命中恒疑似），**不随 v17 维护**；
  - `vitest.qa.config.ts` 一并归档（留在根 `qa/` 会因 `include: ['qa/*.qa.test.ts']` 匹配不到任何文件而让 `vitest` 以「No test files found」失败）；归档后如要运行需按新路径调整 `root`（在 legacy README 中写明命令：`npx vitest run --config qa/legacy-v16/vitest.qa.config.ts`，并按需把 `include` 改为 `qa/legacy-v16/*.qa.test.ts`、`root` 指向仓库根）；
  - 需要回归时在 v16 分支 / 历史提交上运行。
- 归档后 `qa/` 根目录只留 `legacy-v16/`（不保留任何「必然失败」的脚本），`npm run test` 与 `npx vitest run --config qa/...` 均不再被 v16 用例污染。
- `playwright-core` devDependency **保留**（归档脚本与未来 P2-2 mock e2e 仍需要）。
- 可选（P2-2，本轮不做）：新建 `scripts/e2e-ai-mock.mjs`，拦截 `api.deepseek.com` 返回固定 JSON，覆盖 v17 主链路。

---

## 8. 待明确事项 / 风险（已给默认结论，不阻塞实现）

### 8.1 PRD §15 待确认问题的架构默认结论

| # | 问题 | 默认技术结论 |
| --- | --- | --- |
| 1 | 「仅转写命中升违规」是否加醒目标记便于排序 | **不做**。verdict 文案已写明「（AI 转写经规则库复核）」，`hitCertaintyLabel` 也区分 `确定（AI 转写）`；再加状态位/排序权重会牵动队列筛选、导出列与真值表，收益低于成本 |
| 2 | `readable=partial` 是否降级为「疑似」 | **按 PRD 真值表 #12 保持 `passed`**，但 verdict 明确写出「（部分文字可读，未发现风险）」，让复核人员一眼看出可读性折扣（零成本） |
| 3 | 费用二次确认阈值 | 用**张数阈值** `AI_BATCH_CONFIRM_THRESHOLD = 10`（会话内一次）。不做金额计算：单价会变、且无后端可查价；tokens 已在界面与导出展示，够用 |
| 4 | `aiHits` / `aiAssisted` 等统计命名是否改 | **字段名一律保持 `ai*` 不变**（降低导出/测试/JSON 兼容改动面），**展示文案统一为「AI 审核」**（报告信息行名、StatsBar、README） |
| 5 | 是否出「v16 → v17 导出字段差异说明」 | **写进 README「升级说明」小节**（含 JSON 新增 `schemaVersion: 2` 与移除的 5 个字段），不单独出文档 |

### 8.2 实现风险与缓解（工程师请重点看）

| 风险 | 后果 | 缓解 |
| --- | --- | --- |
| 状态推导出现第二个入口 | 「AI 判红线但状态疑似」的老毛病复发，直接违反 D1 | 只允许 `deriveStatusFromAi`；T12 grep 检查 3 个调用点；`audit.test.ts` 真值表覆盖 |
| `mergeAiResults` 第一参不是 `[]`（残留 v16 的 `ocrHits`） | 语义混乱、`origin` 可能为 undefined | 三处调用统一写 `mergeAiResults([], aiQuotes, direct)` |
| 忘了迁 `loadImageElement` 就删 `ocr.ts` | 入队宽高为 0 → 所有图片不可审核（白屏级故障） | T02 先迁 `files.ts` 再在 T06 删 `ocr.ts`；`addFiles` 的 `loadImageElement` import 改到 `files.ts` |
| `rematchItemWithRules` 仍读 `item.ocr` | 复验恒 `changed=false`，闭环失效且 TS 报错 | T04 改为 `matchAiQuotes(item.ai, …)`；`transcriptHits*` 字段改名后全仓搜 `ocrHitsBefore` |
| 低置信度封顶误伤 `ai-direct` | 低置信度的红线 finding 被降成「疑似」 | `hitRiskTier` 里封顶条件显式加 `origin === 'ai'`；单测覆盖 direct + lowConfidence → 4 |
| `ai.overall` 为 undefined 时访问 | 运行时崩溃（解析兜底路径） | 统一 `ai?.overall?.xxx`；`describeVerdict` 内部全部可选链 |
| 中间态误留死代码（`enabled` / `always` / `trigger` / `ocr`） | grep 验收不通过、旧开关复活 | T12 的 4 条 grep 命令作为门禁 |
| `dist/` 旧产物残留 tesseract 资源 | 「构建产物不含 tesseract」验收失败 | 构建前 `rm -rf dist`，构建后 `find dist -name "*traineddata*" -o -name "worker.min.js" -o -name "tesseract-core*"` 必须为空 |
| QA 脚本残留必然失败 | 仓库带病 | §7.4 归档到 `qa/legacy-v16/`（配置 include 不匹配子目录） |

### 8.3 已确认决策（不再讨论）

D1 AI 结论直接定级 / D2 规则库与匹配引擎保留 / D3 未配 Key 强制先配置 / D4 彻底清理 OCR —— 全部按 PRD §6 落地，本文档不含任何重新讨论。

---

## 9. 任务依赖图

```mermaid
graph TD
    T01["T01 依赖与资源清理<br/>package/lock, public/*, index.html, qa 归档"]
    T02["T02 模型 + AiSettings v3<br/>types.ts, aiSettings.ts, ai.ts, files.ts"]
    T03["T03 判定口径单一入口<br/>audit.ts: hitRiskTier / deriveStatusFromAi / describeVerdict"]
    T04["T04 沉淀复验改 quotes<br/>ruleSuggestion.ts"]
    T05["T05 导出改造<br/>export.ts"]
    T06["T06 审核调度重写 + 删 OCR<br/>App.tsx, 删 ocr.ts / ocrErrors.ts"]
    T07["T07 顶栏 + 设置弹窗<br/>TopBar.tsx, AiSettingsDialog.tsx"]
    T08["T08 详情面板<br/>DetailPanel.tsx"]
    T09["T09 预览/空态/统计/文案<br/>PreviewStage, EmptyState, StatsBar, AiRuleDialog"]
    T10["T10 单元测试改造<br/>6 个测试文件 + 删 ocrErrors.test.ts"]
    T11["T11 README 全量同步 + 升级说明"]
    T12["T12 构建 / 测试 / 残留清理收口"]

    T01 --> T02
    T02 --> T03
    T03 --> T04
    T03 --> T05
    T02 --> T06
    T03 --> T06
    T04 --> T06
    T02 --> T07
    T06 --> T07
    T03 --> T08
    T02 --> T09
    T03 --> T09
    T03 --> T10
    T04 --> T10
    T05 --> T10
    T06 --> T11
    T07 --> T11
    T08 --> T11
    T09 --> T11
    T10 --> T11
    T11 --> T12
    T10 --> T12
```

**关键路径**：T01 → T02 → T03 → T04 → T06 → T11 → T12（7 步）。可并行：T05 与 T04；T07 / T08 / T09 彼此独立（都只依赖 T02/T03）。

---

## 附录 A · 类图（数据结构与接口关系）

```mermaid
classDiagram
    class ImageItem {
      +string id
      +string name
      +number size
      +string type
      +string url
      +number width
      +number height
      +ImageStatus status
      +string error?
      +MatchHit[] matches
      +AiAssistResult ai?
      +HumanReview humanReview
      +number addedAt
    }

    class AiAssistResult {
      +AiAssistStatus status
      +string model?
      +number ms?
      +Readable readable?
      +string note?
      +AiQuote[] quotes?
      +AiOverall overall?
      +AiFinding[] findings?
      +string[] pending?
      +AiTerm[] terms?
      +number attempts?
      +AiUsage usage?
      +boolean truncated?
      +string error?
      +string reason?
    }

    class AiOverall {
      +AiConclusion conclusion
      +string level  %% AiRiskLevel 或 none
      +string summary
    }

    class AiFinding {
      +string quote
      +string issue
      +AiRiskLevel riskLevel
      +AiRiskType riskType
      +string[] ruleIds
      +BBox bbox
      +number confidence
      +string reason
      +string suggestion
      +string[] pending
    }

    class AiQuote {
      +string text
      +BBox bbox
      +number confidence
      +boolean stylized
    }

    class AiUsage {
      +number promptTokens
      +number completionTokens
      +number totalTokens
    }

    class MatchHit {
      +string id
      +string ruleId
      +string[] ruleIds
      +RuleRef[] rules
      +string term
      +Severity severity
      +MatchMode mode
      +Certainty certainty
      +number similarity
      +string matchedText
      +string context
      +BBox bbox
      +number[] wordIndexes
      +number avgConfidence  %% 可为 null
      +boolean lowConfidence
      +HitOrigin origin
      +string aiReason?
      +AiRiskLevel aiRiskLevel?
      +AiRiskType aiRiskType?
      +string aiIssue?
      +string aiSuggestion?
      +string[] aiPending?
    }

    class OcrResult {
      <<文本证据模型 · 由 buildAiOcr 从 ai.quotes 构造>>
      +string text
      +OcrWord[] words
      +OcrLine[] lines
      +number width
      +number height
      +number confidence
    }

    class AiSettings {
      +string apiKey
      +string model
      +string baseUrl
      +string detail  %% low 或 original
      +boolean rememberKey
    }

    class AuditModule {
      <<src/lib/audit.ts>>
      +hitRiskTier(hit) RiskTier
      +deriveStatusFromAi(ai, hits) ImageStatus
      +aiStatusError(ai, status) string?
      +describeVerdict(item) string
      +hitCertaintyLabel(hit) string
      +hitIsDefinite(hit) boolean
      +finalConclusion(item) FinalConclusion
      +computeReviewSummary(items) ReviewSummary
    }

    class AiModule {
      <<src/lib/ai.ts>>
      +buildRulesPrompt(rules) string
      +buildAiOcr(quotes, w, h) OcrResult
      +matchAiQuotes(ai, w, h, rules) MatchHit[]
      +matchAiFindings(findings, rules, w, h) MatchHit[]
      +mergeHits(base, incoming) MatchHit[]
      +mergeAiResults(ocrHits, aiQuoteHits, directHits) MatchHit[]
      +parseAiExtraction(content, w, h) ParsedAiExtraction
      +runAiAssist(input) AiAssistResult
    }

    class RuleSuggestionModule {
      <<src/lib/ruleSuggestion.ts>>
      +buildRuleDraftFromFinding(...)
      +buildRuleDraftFromHit(...)
      +upsertRuleFromDraft(rules, draft)
      +rematchItemWithRules(item, rules) RematchItemResult
      +findFindingForHit(ai, hit)
    }

    class AiSettingsModule {
      <<src/lib/aiSettings.ts>>
      +loadAiSettings() AiSettings
      +saveAiSettings(settings)
      +normalizeAiSettings(input) AiSettings
      +isAiReady(settings) boolean
    }

    class ExportModule {
      <<src/lib/export.ts>>
      +buildOverviewRows(items, meta)
      +buildHitRows(items, meta)
      +buildAiOpinionRows(items)
      +buildReportJson(items, rules, meta)
      +runExport(kind, items, rules)
    }

    class FilesModule {
      <<src/lib/files.ts>>
      +validateImageFile(file) string?
      +loadImageElement(url) HTMLImageElement
    }

    ImageItem "1" --> "0..1" AiAssistResult : ai
    ImageItem "1" --> "0..*" MatchHit : matches
    AiAssistResult "1" --> "0..1" AiOverall
    AiAssistResult "1" --> "0..*" AiFinding
    AiAssistResult "1" --> "0..*" AiQuote : quotes
    AiAssistResult "1" --> "0..1" AiUsage
    AiModule ..> OcrResult : buildAiOcr 构造
    AiModule ..> MatchHit : 产出 origin=ai / ai-direct
    AuditModule ..> MatchHit : hitRiskTier 读取
    AuditModule ..> AiAssistResult : deriveStatusFromAi 读取
    RuleSuggestionModule ..> AiModule : matchAiQuotes / mergeAiResults
    RuleSuggestionModule ..> AuditModule : deriveStatusFromAi
    ExportModule ..> AuditModule : STATUS_LABEL / labels / summary
    AiSettingsModule ..> AiModule : resolveAiModel / 默认值
```

---

## 附录 B · 验收清单（对应 PRD §14，工程师自检用）

- [ ] `package.json` / `package-lock.json` 无 `tesseract.js`；`public/` 无 `tessdata|tesseract|tesseract-core`；`dist/` 无 `traineddata / worker.min.js / tesseract-core*`
- [ ] `src/lib/ocr.ts`、`ocrErrors.ts`、`__tests__/ocrErrors.test.ts`、`scripts/e2e-ocr.mjs` 已删
- [ ] `grep -rn "tesseract\|ocrErrors\|createOcrWorker\|shouldTriggerAi\|AI_LOW_CONFIDENCE_THRESHOLD" src/` 零命中（`matcher.ts` / `demoImages.ts` 注释除外）
- [ ] `grep -rn "\.ocr\b\|ocrMs\|trigger" src/` 零命中
- [ ] `npx tsc -b && npx vite build` 通过；`npm run test` 全绿
- [ ] 未配 Key：4 个入口全部 toast + 打开设置弹窗、不进入审核、不生成演示图
- [ ] 真值表 19 行各有单测；#8/#9/#11/#4/合并取高档 有专门用例
- [ ] 顶栏徽标恒琥珀色、按钮「AI 设置」、无「图片不上传」表述
- [ ] 弹窗无「启用」「所有图片都走 AI 主审」开关、未配 Key 有警告条
- [ ] Tab 为「命中详情 / 转写文本 / AI 审核意见」，「转写文本」高亮命中片段
- [ ] 「显示转写框」有效，全 0 框不绘制
- [ ] 人工复核三态正常、机器状态不变
- [ ] 取消：顶栏立即复位、已完成保留、在途回退待审核、无 console error
- [ ] 沉淀：写库 → 立即 quotes 复验 → 状态按新口径更新 → 未重新请求 AI；三条 toast 文案正确
- [ ] 导出：17 列 / 28 列 / JSON 字段 / XLSX 报告信息说明
- [ ] 存储迁移：v1 / v2 → v3，Key 保留，损坏回退默认
- [ ] README 无「本地处理，图片不上传」「零外部请求」「tesseract」；含升级说明；用例数与实际一致
