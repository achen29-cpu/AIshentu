# 增量 PRD · v17：移除本地 OCR，AI 成为唯一审核引擎

> 变更性质：**架构简化 + 判定口径调整**（在 v16 基础上做减法，不新增引擎、不新增后端、不更换模型供应商）
> 上游文档：`README.md`（v16 现状）、`docs/ai-compliance-prompt.md`（AI 判定依据原文）

---

## 1. 项目信息

| 项 | 内容 |
| --- | --- |
| Language | 中文 |
| Programming Language | TypeScript + Vite + React + MUI + Tailwind CSS（沿用现状，不引入新依赖） |
| Project Name | `tushan_ai_only_audit`（仓库：`图审工具`，站点名：图审哨兵 · 电商上新图审台） |
| 版本 | v16 → **v17** |
| 原始需求 | 「本地 OCR（tesseract.js）识别准确度不高，把 OCR 直接移除，全部交由 AI 去审核。」 |

### 现状（v16，改动起点）

- 链路：本地 tesseract.js OCR → 本地规则引擎 `matchOcr` → 判定；AI（DeepSeek 多模态）作为**兜底/主审**并行存在，`always` 默认开启，但 **AI 命中一律「疑似」，绝不升级为违规**，本地 OCR 仍是确定性判定的唯一来源。
- 依赖 OCR 的位置：`src/lib/ocr.ts`、`src/lib/ocrErrors.ts`、`public/tessdata|tesseract|tesseract-core`、`scripts/e2e-ocr.mjs`、`qa/*` 端到端脚本、`ImageItem.ocr / ocrMs`、导出「OCR全文 / OCR上下文」列、详情面板「OCR 全文」Tab、预览区「OCR 词框」、顶栏隐私徽标、`shouldTriggerAi` 触发策略、`AiSettings.always / enabled`。
- 数据落盘范围：仅规则库（`tushan.rules.v1`）、并发数、AI 设置（`tushan.ai.v1` + `tushan.ai.key.v1`）。**审核结果不落盘**，因此不存在历史审核结果的迁移问题。

---

## 2. 背景与问题

| 问题 | 影响 |
| --- | --- |
| tesseract 对艺术字 / 描边字 / 竖排 / 极小字 / 复杂背景识别率低，漏字错字多 | 规则漏报；运营对「已通过」结论不信任 |
| 双引擎（OCR + AI）并存，两套口径互相打架（AI 说红线、状态还是疑似） | 复核成本高、结论自相矛盾、无法对外解释 |
| OCR 资源（~10MB wasm + 中英文模型）拖慢首次审核、增加包体与部署约束 | 首次审核多出数秒；部署需额外维护静态资源 |
| 大量 OCR 专属代码/测试/脚本/导出列/文档 | 维护成本高，v16 已把 AI 设为主审，OCR 的实际价值仅剩「确定性来源」 |

**v17 的取舍**：放弃「本地确定性文本」，换取「识别覆盖率与语义理解」，代价是 **AI 成为单点依赖 + 判定强度依赖模型稳定性 + 数据全部出境**。产品通过「规则库注入提示词 + 转写文本本地规则复核 + 人工复核兜底 + 明确的风险提示」来对冲。

---

## 3. 产品目标

1. **一条链路**：每张图片 = 一次 DeepSeek 多模态请求，AI 同时产出「合规审核意见（overall / findings）」与「逐行转写文本（quotes）」，转写文本再交本地规则引擎复核；不存在离线/纯本地路径。
2. **口径自洽**：AI 结论等级直接决定图片状态（红线/高 → 违规，中/低 → 疑似，合规且无风险发现 → 通过），任何情况下不出现「AI 判红线但状态是疑似」的自相矛盾。
3. **干净移除**：OCR 的依赖、资源、代码、测试、脚本、导出列、界面元素、文档描述全部清除，无残留分支与死代码。

**成功指标（可检验）**：构建产物中不含 tesseract 相关资源与代码；未配置 Key 时无法开始任何审核；同一张图在不同入口（批量 / 单张 / 演示 / 重新审核）得到完全一致的判定；`npm run build` 与 `npm run test` 全绿。

---

## 4. 范围

### In Scope

- 审核链路改造为 AI 唯一引擎；删除 OCR 全部相关代码/资源/依赖/测试/脚本
- 状态推导新口径（含转写复核命中与 ai-direct 命中的统一映射）+ 真值表
- 强制配置 API Key 的前置校验（所有审核入口）
- AI 设置弹窗简化（去掉「启用」「所有图片都走 AI 主审」「触发策略」概念）
- 规则库注入提示词、转写复核、规则沉淀闭环（复验改用 AI 转写文本）
- 详情面板 Tab 替换、预览区框叠加、顶栏隐私徽标、统计卡、空状态、演示图片体验
- 导出（CSV / XLSX / JSON）与统计字段改造
- 存储迁移（`tushan.ai.v1` → v3）
- README 全量同步；单元测试改造与新增；`npm run build` / `npm run test` 通过

### Out of Scope（明确不做）

- ❌ 新增任何 OCR 替代引擎 / 备用模型 / 第二供应商 / 后端服务 / 队列服务
- ❌ 本地缓存审核结果、断点续审、跨会话历史记录
- ❌ 多模型对比、投票、置信度融合
- ❌ 规则库内容变更（141 条内置词库、豁免短语、导入导出、类别体系全部保持原样）
- ❌ 新增「AI 判断是否需要复核」之类的二次判定
- ❌ 权限/多用户/协作（继续纯本地单机）

---

## 5. 用户故事

| # | 角色 | 故事 |
| --- | --- | --- |
| US-1 | 电商运营（批量上新） | 作为运营，我把 50 张主图拖进来点「开始审核」，希望每张图都被 AI 真正看过（而不是依赖一个读不准的 OCR），一眼看到哪几张必须改、哪几张只是提醒。 |
| US-2 | 电商运营（首次使用） | 作为第一次使用的运营，我希望系统明确告诉我「图片会发给 AI、会产生费用」，并在没配 Key 时直接把我带到配置弹窗，而不是跑完一轮却什么都没审核。 |
| US-3 | 审核复核人员 | 作为复核人员，我希望看到 AI 判「红线必改」的图片状态就是「违规」、判「中/低」的是「疑似」、没有风险发现的是「通过」，并且能点开逐行转写文本核对证据、看到每个问题的依据与改写建议。 |
| US-4 | 审核复核人员 | 作为复核人员，我不同意 AI 的结论时可以「确认违规 / 标记误报」，最终结论以我的复核为准。 |
| US-5 | 合规负责人 | 作为合规负责人，我希望 AI 发现的新问题能一键沉淀进规则库，下次审核时规则库会随提示词一起给 AI 作为判断依据，转写文本也会被本地规则引擎逐条复核，避免同类问题反复漏判。 |
| US-6 | 合规负责人 | 作为合规负责人，我希望导出的报告里能看到 AI 结论、逐行转写证据、token 用量，而不是一张只有「通过/违规」的空表。 |

---

## 6. 已确认的四项决策（不可变更，仅落地细化）

| # | 决策 | 落地要点 |
| --- | --- | --- |
| D1 | **AI 结论直接定级** | 红线/高 → 违规；中/低 → 疑似；合规且无风险发现 → 通过；灰度 finding 只提醒、不生成命中、不影响状态；人工复核仍可覆盖最终结论。转写复核命中与 ai-direct 命中**统一按风险档映射**（见 §7）。 |
| D2 | **规则库与匹配引擎保留** | 规则库继续经 `buildRulesPrompt` 注入提示词；AI 返回的 `lines` 仍由 `matchAiQuotes` 交本地规则引擎复核，命中保留（`origin: 'ai'`）；「AI 发现沉淀为规则」闭环保留，「立即复验」改为基于当前图片已有的 AI 转写文本（不再有 `ocr` 字段）；规则管理 / 导入导出 / 141 条内置库 / 豁免短语不删。 |
| D3 | **未配置 Key 强制先配置** | 任何审核入口点击前校验「已配置 API Key」，未就绪 → toast 提示 + 直接打开 AI 设置弹窗 + 不进入审核；**不再存在离线/纯本地审核路径**。`enabled` / `always` 两个开关的结论见 §10.2。 |
| D4 | **彻底清理 OCR** | 删除 tesseract.js 依赖、`public/tessdata`、`public/tesseract`、`public/tesseract-core`、`src/lib/ocr.ts`、`src/lib/ocrErrors.ts`、`scripts/e2e-ocr.mjs` 及 OCR 相关测试；同步更新 README、导出列与 JSON 字段。**不保留旧 OCR 代码**。 |

---

## 7. 状态口径（核心）

### 7.1 三个概念分离

| 概念 | 含义 | 用途 |
| --- | --- | --- |
| `riskTier`（风险档） | 红线 4 / 高 3 / 中 2 / 低 1 | **唯一决定图片状态** |
| `certainty`（确定/疑似） | 匹配强度（精确 vs 容错 / 语义） | 仅展示与导出，**不再参与状态推导** |
| `origin`（命中来源） | `ai`（转写复核）/ `ai-direct`（AI 直接识别） | 展示来源与位置估算说明 |

### 7.2 命中风险档的取法（新增纯函数 `hitRiskTier(hit)`）

| 命中来源 | 风险档来源 | 映射 |
| --- | --- | --- |
| `ai-direct`（非灰度 finding） | `hit.aiRiskLevel` | 红线→4 / 高→3 / 中→2 / 低→1 |
| `ai`（转写文本经规则引擎复核命中） | 命中规则的 `severity` | 高→3 / 中→2 / 低→1（本地规则无「红线」档） |
| 同处合并后的命中（同时带 `severity` 与 `aiRiskLevel`） | **两者取更高档** | 例：转写命中「中」+ 同处 direct「红线」→ 4 → 违规 |
| 低置信度转写命中（`lowConfidence`，词平均置信度 < 55） | **封顶为「中」（2）** | 即使规则级别为「高」也只到「疑似」，避免低质量转写误判违规 |

> 结论：`hitRiskTier` 只取 `max(tier(severity), tier(aiRiskLevel))`，再叠加「低置信度封顶中档」一条约束。合并去重逻辑（`mergeAiResults`）无需重写，只要保证合并后的命中保留更高档的 `aiRiskLevel` 与 `severity`（现状已满足）。

### 7.3 状态推导顺序（新增 `deriveStatusFromAi(ai, hits)`，替换原 `deriveStatus(hits)`）

按顺序短路，第一条命中即返回：

1. 图片文件校验失败 / 解码失败 → `failed`（不发起任何 AI 请求）
2. `ai.status !== 'ok'` → 见 §7.5 失败表
3. 命中中存在 `riskTier ≥ 3` → **`violation`**
4. `ai.overall.conclusion === 'redline'` 或 `ai.overall.level ∈ {redline, high}` → **`violation`**（AI 判红线但未能定位到具体命中时的兜底，禁止出现「判红线 / 状态疑似」）
5. 命中中存在 `riskTier ∈ {1,2}` → **`suspected`**
6. `ai.overall.conclusion === 'risky'` 或 `ai.overall.level ∈ {medium, low}` → **`suspected`**
7. `ai.readable === 'unreadable'` → **`failed`**（AI 自己说读不出、又没报任何风险，不能当「通过」）
8. 其余 → **`passed`**

> 优先级原则：**命中优先于 overall 结论**（保守口径，宁可多报）；overall 优先于「无发现即通过」。`overall` 与 `findings` 冲突时一律取更严重的一方，不额外提示（解析器 `parseAiExtraction` 现有的 conclusion/level 推导逻辑保持不变）。

### 7.4 状态真值表（验收基准）

| # | `ai.status` | `overall`（conclusion / level） | 非灰度 findings | 转写复核命中 | 图片状态 | 结论区展示文案（verdict） |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | ok | 合规 / 无 | 0 | 0 | **通过** | `AI 审核通过：未发现违规风险（转写 N 行）` |
| 2 | ok | 合规 / 无 | 0 | 有（中/低） | **疑似** | `N 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核` |
| 3 | ok | 合规 / 无 | 0 | 有（高） | **违规** | `N 处命中 · 最高风险「高」（AI 转写经规则库复核）` |
| 4 | ok | 合规 / 无 | 0 | 仅低置信度命中 | **疑似** | `N 处疑似命中（AI 转写·低置信度），建议人工复核` |
| 5 | ok | 合规 / 无 | 灰度 k 项，无其他 | 0 | **通过** | `AI 审核通过（另有 k 项灰度提醒，可保留需补备注）` |
| 6 | ok | 有风险 / 中或低 | ≥1 | 任意 | **疑似** | `AI 判定有风险（中/低）：N 处命中，建议人工复核` |
| 7 | ok | 有风险 / 中或低 | 0（quote 为空等未定位） | 0 | **疑似** | `AI 判定有风险（中/低），未定位到具体表述，请人工复核` |
| 8 | ok | 红线必改 / 红线或高 | ≥1 | 任意 | **违规** | `AI 判定红线必改（红线/高）：N 处命中 · 规则命中 X 处 / AI 直接识别 Y 处` |
| 9 | ok | 红线必改 / 红线或高 | 0（未定位） | 0 | **违规** | `AI 判定红线必改（未定位到具体表述），请人工复核` |
| 10 | ok | 任意 | 任意 | 任意（同时满足） | 按 §7.3 最高档 | 取命中/overall 中更严重的一档 |
| 11 | ok | 合规 / 无 | 0 | 0，且 `readable = unreadable` | **审核失败** | `AI 未能读出图片文字（readable=unreadable），请人工复核该图片` |
| 12 | ok | 合规 / 无 | 0 | 0，且 `readable = partial` | **通过** | `AI 审核通过（部分文字可读，未发现风险）` |
| 13 | error（重试后仍失败） | — | — | — | **审核失败** | `AI 审核失败：{中文错误原因}`（可点「重新 AI 审核」） |
| 14 | cancelled（用户取消） | — | — | — | **待审核** | `已取消，未完成审核`（不计入失败，已完成的结果保留） |
| 15 | skipped（历史数据/异常） | — | — | — | **待审核** | `未执行：未配置 API Key`（新架构下不再产生） |
| 16 | running | — | — | — | **审核中** | `AI 审核中…` |
| 17 | （无 ai，文件校验/解码失败） | — | — | — | **审核失败** | `图片解码失败，文件可能已损坏` / 校验原因（不发起请求） |
| 18 | 任意 | 任意 | 任意 | 人工复核 `confirmed` | 机器状态不变，**最终结论 = 违规** | 最终结论行显示「违规（人工确认）」 |
| 19 | 任意 | 任意 | 任意 | 人工复核 `false_positive` | 机器状态不变，**最终结论 = 通过** | 最终结论行显示「通过（人工标记误报）」 |

**补充约定**

- **状态枚举不变**：`pending | processing | violation | suspected | passed | failed`（不新增枚举值，降低导出/筛选/测试的改动面）。
- **状态文案调整**：`failed` 的展示标签由「识别失败」改为「**审核失败**」（涵盖 AI 失败 / 不可读 / 文件校验失败，具体原因看 `error`）；`processing` 由「识别中」改为「**审核中**」；`passed` / `violation` / `suspected` / `pending` 不变。
- **命中确定性标签**（`hitCertaintyLabel`）重定义：
  - `origin: 'ai-direct'` → `AI 判定（红线|高|中|低）`（不再出现「疑似（AI 直接识别）」，避免与「违规」状态冲突）
  - `origin: 'ai'` 且精确且非低置信度 → `确定（AI 转写）`
  - `origin: 'ai'` 且容错命中 → `疑似（AI 转写）`
  - `origin: 'ai'` 且低置信度 → `疑似（AI 转写·低置信度）`
- `hitIsDefinite` 保留但**语义收窄为「展示/导出字段」**（`origin==='ai' && certainty==='exact' && !lowConfidence`），状态推导不再调用它。
- 灰度（`riskLevel: 'gray'`）finding 保持现状：不生成命中、不进 `item.matches`、不计入命中数，只进 `ai.findings` 与「灰度提醒」展示/统计。
- `origin: 'ocr'` 分支全部删除；命中来源只有 `ai` / `ai-direct` 两种。

---

## 8. 需求池

### P0（Must have，缺一不可上线）

| ID | 需求 | 验收要点 |
| --- | --- | --- |
| P0-1 | **AI 唯一审核链路** | 每张待审图片只走：`encodeImageForAi`（最长边 ≤1280 / JPEG 0.86）→ `POST {Base URL}/chat/completions`（`thinking: disabled`、`max_tokens: 12288`、`temperature: 0`、`json_object`、规则库块）→ `parseAiExtraction` → `matchAiFindings`（ai-direct）+ `matchAiQuotes`（ai）→ `mergeAiResults` → `deriveStatusFromAi`。**没有任何 OCR 调用路径**。单张图片恰好 1 次请求（可重试错误最多 2 次、400/422 兼容重试 1 次）。 |
| P0-2 | **强制配置 API Key** | 点击「开始审核 / 单张审核 / 重新 AI 审核 / 生成演示图片并一键体验」时，若 API Key 为空 → toast「请先在 AI 设置中配置 DeepSeek API Key」+ 自动打开 `AiSettingsDialog` + **不进入审核、不生成演示图片**；`isAiReady` 语义改为「apiKey 非空」（`enabled` 概念废弃）。 |
| P0-3 | **状态新口径** | 实现 `hitRiskTier` + `deriveStatusFromAi`，逐条满足 §7.4 真值表 19 行；`hitCertaintyLabel` 文案按 §7.3 补充约定重定义；`STATUS_LABEL.failed` → 「审核失败」、`processing` → 「审核中」。 |
| P0-4 | **OCR 彻底移除** | 删除：`tesseract.js` 依赖（含 lock）、`public/tessdata`、`public/tesseract`、`public/tesseract-core`、`src/lib/ocr.ts`、`src/lib/ocrErrors.ts`、`scripts/e2e-ocr.mjs`、`src/lib/__tests__/ocrErrors.test.ts`；`src/App.tsx` 中 worker 生命周期、`terminateGracefully`、`cancelSignal` 竞速、`postMessage` 噪声兜底等 OCR 专属逻辑一并删除；`dist/` 与 `public/` 中不再出现任何 `traineddata / worker.min.js / tesseract-core` 文件。**`loadImageElement` 必须迁移**（见 §17 注意点 1）。 |
| P0-5 | **数据模型与存储迁移** | `ImageItem` 删除 `ocr` / `ocrMs`；`AiAssistResult` 删除 `trigger`；`AiTrigger` 类型删除；`shouldTriggerAi` 与 `AI_LOW_CONFIDENCE_THRESHOLD` 删除；`tushan.ai.v1` 升至 `version: 3`（见 §11）。 |
| P0-6 | **规则库 / 沉淀闭环适配** | 规则库继续注入提示词（`buildRulesPrompt` 不改）；转写复核命中保留；沉淀弹窗不删任何字段；**立即复验改为基于 `item.ai.quotes`**（`rematchItemWithRules` 改用转写文本，命中 `origin: 'ai'`），复验后状态按 `deriveStatusFromAi(item.ai, merged)` 重算；无转写文本时 toast「该图片无 AI 转写文本可复验，后续审核将使用新规则」。 |
| P0-7 | **取消 / 失败 / 重试 / 并发** | 取消：abort 在途 `fetch`，该张回退 `pending` 且保留 `ai.status='cancelled'`，已完成结果保留，顶栏立即复位为「开始审核」，可立即再次开始；失败：`AiRequestError` 全错误码沿用 v16 中文提示（401/402 不重试、429/5xx/超时/空内容/非法 JSON/截断重试 1 次、400/422 兼容请求体重试），失败图片状态为 `failed` + `error`；重试：详情面板「重新 AI 审核」对单张重跑（不再依赖 OCR 结果）；并发：并发设置（1/2）语义改为「AI 请求并发数」，默认 1，审核中禁止改；`runId` 会话令牌机制保留，过期回调丢弃。 |
| P0-8 | **人工复核** | 确认违规 / 标记误报 / 撤销 全部保留；`finalConclusion` 优先级不变（`failed`/`pending` 不参与覆盖）；人工复核不改变机器状态与命中列表；`reviewable` 仍为 `violation / suspected / passed`。 |
| P0-9 | **导出与统计** | 按 §12 改造 CSV / XLSX / JSON；`computeReviewSummary` 移除 OCR 相关累计、保留并继续累加 AI 统计与 tokens；`StatsBar` 标签「识别失败」→「审核失败」。 |
| P0-10 | **README 与文档更新** | 全量同步：定位（浏览器本地处理 → 图片发送至 DeepSeek）、功能总览、目录结构、关键实现说明（删除 OCR 章节、合并「AI 识图兜底」与「方案 A」为「AI 审核链路」）、判定口径、导出、测试、已知限制、隐私与数据出境。README 中不得再出现「本地处理，图片不上传」「零外部请求」等与事实不符的表述。 |
| P0-11 | **单元测试与构建通过** | `npx tsc -b && npx vite build` 通过（无 OCR 相关报错）；`npm run test` 全绿；`audit.test.ts` 按新口径重写（真值表逐行覆盖）；`matcher.test.ts` 中依赖 `buildOcrResult` 的用例改为手写 `OcrResult` fixture（matcher 引擎本身不改）；`aiSettings.test.ts` 覆盖 v1/v2 → v3 迁移；`export.test.ts` 覆盖新列/新字段；`ruleSuggestion.test.ts` 覆盖基于 quotes 的复验。 |

### P1（Should have）

| ID | 需求 | 说明 |
| --- | --- | --- |
| P1-1 | `AiSettingsDialog` 精简 | 移除「启用 AI 识图兜底」开关、「所有图片都走 AI 主审（always）」开关、「触发策略」说明；保留 API Key（必填、密码框可切换）、模型、Base URL、图像 detail、记住 API Key、测试连接；未配 Key 时顶部显示警告条「未配置 API Key，无法开始审核」；「使用前请知悉」改写为强制告知（所有图片都会发送至 AI / 数据出境 / 耗时与费用 / 可能误判）。 |
| P1-2 | TopBar 改造 | 隐私徽标恒为琥珀色「所有图片都会发送至 DeepSeek AI 审核（数据出境）」；按钮「AI 兜底」→「**AI 设置**」，状态文案：未配 Key →「待配置 Key」（警示色）/ 已配 →「已就绪」；「开始审核」在队列已全部审核完成时 tooltip 追加「将重新发送 AI 请求（产生 token 费用）」。 |
| P1-3 | `DetailPanel`「OCR 全文」Tab → 「**转写文本**」Tab | badge = 转写行数；内容源改为 `ai.quotes`（逐行 + 置信度 + 艺术字标记 + 「未定位」）；高亮复用现有 `hitByWord` 逻辑（转写命中的 `wordIndexes` 即 `quotes` 下标，无需重写）；顶部工具条显示「AI 转写 N 行 · 平均置信度 X」；「复制全文」复制 `quotes[].text` 以 `\n` 连接；空态：「尚无转写文本」；`readable=unreadable` 时展示空态并说明原因。 |
| P1-4 | `PreviewStage` | 「显示 OCR 词框」→「显示转写框」（数据源 `ai.quotes`，`bbox` 全 0 的 quote 跳过不绘制）；副信息去掉 `OCR xx ms` 与「页面置信度」，改为 `AI {formatDuration(ai.ms)}` + `转写 N 行`；进度文案去掉 OCR 阶段百分比（单张无子进度，进度条按张数推进）。 |
| P1-5 | `EmptyState` | 首屏文案改为「批量拖入商品主图 / 详情图，由 AI 逐张审核（合规意见 + 逐行转写证据），并按规则库复核」；卖点卡「本地 OCR · 中英双语」→「AI 全图审核 · 规则库协同」；「生成演示图片并一键体验」先校验 Key（未配 → toast + 打开设置弹窗，不生成图片）。 |
| P1-6 | `StatsBar` / 队列筛选 | 「识别失败」→「审核失败」；统计卡 hint 保持（待审 / 已复核）；可选在「待复核」卡 hint 追加「AI 累计 {aiTotalTokens} tokens」。 |
| P1-7 | 数据出境 / 费用二次确认 | 本次待审图片数 ≥ 10 时，点击「开始审核」弹出一次确认：「本次将发送 N 张图片至 DeepSeek AI 审核（数据出境，将产生 token 费用），是否继续？」；同一次会话确认后不再重复提示（阈值与「不再提示」策略由架构师用常量实现，可配置）。 |
| P1-8 | 规则沉淀弹窗文案 | 按钮 title / 提示去 OCR：「把这条 AI 发现加入规则库，后续 AI 转写读到相同表述即可由规则库直接命中，无需再次判读」；toast 文案「当前图片 OCR 文本已命中」→「当前图片 AI 转写文本已命中」。 |

### P2（Nice to have）

| ID | 需求 |
| --- | --- |
| P2-1 | JSON 报告增加 `schemaVersion: 2` 字段并在 README 说明 v16→v17 字段差异（`ocrText / ocrWords / ocrConfidence / ocrMs / ai.trigger` 移除）。 |
| P2-2 | 用 mock 版 QA 端到端脚本替代 `scripts/e2e-ocr.mjs`（拦截 `api.deepseek.com` 返回固定 JSON），覆盖 v17 主链路。 |
| P2-3 | 429 限流时自动把本次会话并发降为 1 并 toast 提示（避免连环 429）。 |
| P2-4 | 导出「AI 转写文本」列长度上限做成常量（默认 2000 字符，可按批次调）。 |

---

## 9. 关键流程

### 9.1 批量审核主流程（`startAudit`）

```
开始审核
  ├─ 校验：队列有效图片数 > 0（否则 toast「队列中没有可审核的图片」）
  ├─ 校验：API Key 非空（否则 toast + 打开 AiSettingsDialog，终止）
  ├─ 提示：无启用规则 → toast「当前没有启用的规则，AI 仍会按 A–H 判定口径判断，ruleIds 返回 []」（不阻断）
  ├─ 提示：待审数 ≥ 10 → 数据出境/费用二次确认（P1-7）
  ├─ runId++（会话令牌）、清空目标项结果（status=pending / matches=[] / ai=undefined / humanReview=none）
  ├─ 并发通道 1..2：逐张
  │    ├─ status = processing；pushRun(stage='AI 审核中')
  │    ├─ runAiAssist({ url, width, height, settings, rules, signal })
  │    ├─ ok      → aiQuotes + direct → mergeAiResults([], aiQuotes, direct)
  │    │             → status = deriveStatusFromAi(ai, merged)
  │    ├─ error   → ai 落盘 + status='failed' + error=中文原因（可重试）
  │    ├─ cancel  → status='pending' + ai={status:'cancelled'}（不计失败）
  │    └─ 进度：completed / total（无单张百分比）
  └─ 收尾：processing → pending 兜底；runningRef=false；toast「审核完成：共 N/N 张」/「已取消审核，已完成 X/N 张」
```

### 9.2 单张 / 重新审核

- `startSingle(id)`：与批量同一函数（`startAudit([item])`），前置 Key 校验同样生效；对已完成图片即「重新审核」（重新计费）。
- 详情面板「重新 AI 审核此图」（原「AI 复核此图」）：校验 Key → 单张请求 → 合并 → 按新口径重算状态；`manualAiId` 期间禁止并发批量。
- 取消语义：批量取消后已完成的保留，在途项回退 `pending`；再次点击「开始审核」只补未完成/失败项（沿用 `startAll` 现有筛选逻辑）。

### 9.3 规则沉淀 → 立即复验

```
AI 审核完成（item.ai.status = 'ok' 且 quotes 非空）
  → 「AI 审核意见」Tab 的 finding 卡片 / 「命中详情」Tab 的 ai-direct 卡片点「沉淀为规则」
  → AiRuleDialog 确认（字段、校验、去重合并逻辑不变）
  → upsertRuleFromDraft 写库（tushan.rules.v1，source='custom'）
  → rematchItemWithRules(item, newRules)：
        · 以 item.ai.quotes 重跑 matchAiQuotes（新规则库）→ 新转写命中（origin='ai'）
        · 与现有 ai-direct 命中 mergeAiResults 合并（同处 direct 被吸收，风险档取更高）
        · status = deriveStatusFromAi(item.ai, merged)  ← 新口径
  → toast 组合：规则写入结果 + 「当前图片 AI 转写文本已命中 +N 处，判定更新为「违规/疑似」」
                或「当前图片 AI 转写文本未命中该表述，后续审核会使用新规则」
                或「该图片无 AI 转写文本可复验，后续审核将使用新规则」
```

- 复验不重新请求 AI（不产生费用）；不改 `item.ai`、不改人工复核、不影响其他图片。
- 新规则下一次审核时会随 `buildRulesPrompt` 进入提示词，同时转写文本仍由规则引擎复核 —— 双通道生效。

---

## 10. 页面与交互变更点

### 10.1 逐组件清单

| 组件 | 变更 |
| --- | --- |
| `TopBar` | ① 隐私徽标：删除「本地处理 · 图片不上传」分支与「本地 OCR」表述，恒为琥珀色「所有图片都会发送至 DeepSeek AI 审核（数据出境）」，`title` 说明数据出境与费用；② 按钮「AI 兜底」→「AI 设置」，状态「未配置 Key（警示）/ 已就绪」；③ 并发选择器 label「并发」→「AI 并发」；④ 导出菜单去掉「含 OCR 全文」文案；⑤ 「开始审核」在全部已审核时 tooltip 提示会重新请求并计费。 |
| `AiSettingsDialog` | 见 P1-1。删除 `enabled` / `always` 两个开关与「兜底触发场景」说明；保存按钮文案「保存」；保存后 toast「AI 设置已保存」。 |
| `DetailPanel` | ① 三 Tab 改名：`命中详情` / `转写文本`（原 OCR 全文）/ `AI 审核意见`（原 AI 识图）；② 结论区 verdict 文案按 §7.4 模板重写，删除 `页面置信度` 与「N 处 AI 识图疑似命中」旧文案；③ 空态文案去 OCR（「AI 审核完成后，这里会逐条列出命中…」）；④ 「重新 AI 审核此图」按钮保留（未配 Key 时点击 → 打开设置弹窗）；⑤ 命中卡片：`OCR 置信度` → `转写置信度`；`AI 风险 {等级}` chip 保留；位置说明「位置由 AI 估算」保留；⑥ 「AI 审核意见」Tab 总览副信息去掉「触发原因」，保留「模型 · 耗时 · 用量 · 转写 N 行 · 直接识别 N 处 · 灰度 G 项 · 自动重试 N 次 · 可读性」；⑦ 底部提示改为「AI 判定结果直接决定图片状态（红线/高→违规，中/低→疑似，合规→通过），请人工复核确认」。 |
| `PreviewStage` | 见 P1-4。状态提示「识别失败」→「审核失败」；「重试」按钮 → 「重新 AI 审核」。 |
| `EmptyState` | 见 P1-5。 |
| `StatsBar` | 见 P1-6。 |
| `ImageQueue` | 仅标签文案随 `STATUS_LABEL` 联动（「审核失败」「审核中」）；筛选逻辑不变。 |
| `AiRuleDialog` | 仅文案（P1-8），字段与校验不变。 |
| `RulesDialog` / `ImportRulesDialog` | 无变更（规则库不删不改）。 |

### 10.2 `AiSettings` 字段结论（决策 D3 的细化）

| 字段 | 结论 | 理由 |
| --- | --- | --- |
| `enabled` | **移除**（落盘载荷不再写入；读取旧载荷时忽略，内部恒视为已启用） | AI 是唯一引擎，「启用/停用」不再是有意义的开关；保留只会制造「关闭后什么都不会发生」的死路 |
| `always` | **移除**（恒为全量） | 不再有兜底场景分类，所有图片都必须走 AI |
| `apiKey` | 保留，**必填**（空则无法开始审核） | 唯一的前置条件 |
| `model` / `baseUrl` / `detail` | 保留（默认 `deepseek-flash` / `https://api.deepseek.com` / `original`），归一化规则不变 | 代理与成本调优需要 |
| `rememberKey` | 保留（localStorage / sessionStorage 二选一） | 公用电脑场景需要 |
| `trigger`（结果字段） | 移除 | 触发原因不存在了；界面「触发原因」与 JSON `ai.trigger` 一并删除 |
| 并发 `tushan.concurrency` | 保留，语义改为「AI 请求并发数」 | 控制 429 风险与费用节奏 |

> 无「关闭 AI 兜底」的可能，也没有「离线审核」路径 —— 这是本次的产品结论，需在 README 与设置弹窗里明说。

---

## 11. 数据模型与存储迁移

### 11.1 `ImageItem`（`src/lib/types.ts`）

| 字段 | 处置 |
| --- | --- |
| `ocr?: OcrResult` | **删除**。AI 转写证据保留在 `item.ai.quotes`（逐行文本 + 估算框 + 置信度 + 艺术字标记），导出与界面统一从这里取。 |
| `ocrMs?: number` | **删除**。耗时展示改用 `item.ai.ms`；导出列「识别耗时(ms)」改名「审核耗时(ms)」。 |
| `ai?: AiAssistResult` | 保留（去掉 `trigger` 字段）。 |
| `matches` | 保留，`origin` 只剩 `ai` / `ai-direct`。 |
| 其余字段 | 不变。 |

**`OcrResult` / `OcrWord` / `OcrLine` 类型保留**，但角色改为「**文本证据模型**」：由 `buildAiOcr(ai.quotes, w, h)` 构造，仅作为本地规则引擎 `matchOcr` 的输入（`matchRules` 的字符流与坐标映射依赖该结构）。删除该类型会连带改写 `matcher.ts` 全部匹配与坐标逻辑，收益为零、风险极高 —— **不做**。

### 11.2 `AiAssistResult`

- 删除 `trigger`；`status` 只会有 `running | ok | error | cancelled`（`skipped` 保留在类型里做历史兼容，正常流程不再产生）。
- 其余字段（`overall / findings / pending / terms / quotes / readable / attempts / usage / truncated / error`）全部保留。

### 11.3 存储迁移 `tushan.ai.v1`

| 项 | 现状（v16） | v17 |
| --- | --- | --- |
| `version` | 2 | **3** |
| 载荷字段 | `version, enabled, model, baseUrl, detail, always, rememberKey` | `version, model, baseUrl, detail, rememberKey` |
| API Key | `tushan.ai.key.v1`（local / session 二选一） | 不变 |

迁移规则（`loadAiSettings`）：

1. 读到 `version !== 3`（v1 / v2 / 无 version）→ 归一化 `model / baseUrl / detail / rememberKey`，**保留用户已填的 Key**（Key 独立存储，不参与迁移），丢弃 `enabled / always`，以 `version: 3` 回写 localStorage。
2. 已是 `version: 3` → 直接归一化读取，不重复回写。
3. 载荷损坏 / JSON 非法 / 存储不可用 → 回退默认（`model: deepseek-flash`、`baseUrl: https://api.deepseek.com`、`detail: original`、`rememberKey: true`），不抛错（沿用现有 try/catch 降级）。
4. **老用户注意**：v16 里 `enabled: false` 的用户升级后「AI 设置」会直接处于「已就绪（若曾填过 Key）」或「待配置 Key」状态，不会再问是否启用 —— 需在 README 的「升级说明」中写明。

### 11.4 历史审核结果

审核结果只存在于内存（`items` state），刷新即清空 → **无需迁移**。v16 导出的 CSV/XLSX/JSON 文件为离线产物，不做回读兼容（P2-1 在 JSON 里加 `schemaVersion` 供人工识别）。

---

## 12. 导出与统计字段变更

### 12.1 审核总览（CSV / XLSX，17 列 → **17 列**，只换列不增减）

| 列号 | v16 | v17 |
| --- | --- | --- |
| 11 | 识别耗时(ms) | **审核耗时(ms)**（值取 `ai.ms`，无则空） |
| 13 | OCR全文 | **AI 转写文本**（`quotes[].text` 以 ` / ` 连接，超 2000 字符截断加 `…`） |
| 17 | AI 识图 | **AI 审核**（文案结构不变：`红线必改（直接识别 1 处 · 灰度 1 项 · 转写 8 行）`，来源文案去掉「OCR」） |
| 其余 14 列 | — | 不变（机器结论 / 人工复核 / 最终结论 / 命中数 / 最高级别 / 命中词摘要 / 尺寸 / 大小 / 命中明细 / 错误信息 / 导出时间 / 规则库） |

### 12.2 命中明细（28 列，列数不变）

| 列 | 变更 |
| --- | --- |
| 12 命中原文 | 不变（`hit.matchedText`） |
| 13 OCR上下文 | → **转写上下文**（`hit.context`，取自转写行文本） |
| 23 词平均置信度 | 不变（来自转写行置信度，可能为空） |
| 25 命中来源 | 取值只有 2 种：`AI 转写（位置为 AI 估算）` / `AI 直接识别（位置为 AI 估算）`（`originLabel` 删除 `OCR` 分支） |
| 26/27/28 AI 判定理由 / 风险等级 / 改写建议 | 不变 |
| 9 确定/疑似 | 取值按 §7.3 新标签（`确定（AI 转写）` / `疑似（AI 转写）` / `疑似（AI 转写·低置信度）` / `AI 判定（红线|高|中|低）`） |

### 12.3 XLSX「AI 审核意见」sheet（18 列）与「报告信息」sheet

- 「AI 审核意见」18 列**不变**（灰度项也列出）。
- 「报告信息」：保留 `AI 识图图片数 / AI 识图失败 / AI 识图命中 / AI 直接识别命中 / AI 灰度提醒` 与 3 行 tokens（改名可选：`AI 审核图片数 / AI 审核失败`）；**「说明」行必须重写**为 v17 口径：
  > 「人工复核结论优先于机器判定。AI 为唯一审核引擎：AI 判定风险等级为红线/高 → 违规，中/低 → 疑似，合规且无风险发现 → 通过；灰度提醒只提醒、不生成命中、不影响状态；转写文本经本地规则引擎复核，低置信度（< 55）命中按疑似处理。AI 结论可能存在误判与漏判，请人工复核确认。」
- 「规则库」sheet（10 列）不变。

### 12.4 JSON 报告

- `items[]` **删除**：`ocrMs`、`ocrConfidence`、`ocrText`、`ocrWords`；`ai.trigger` 删除。
- `items[]` **保留**：`ai.quotes[]`（逐行转写证据，即「AI 转写文本」的完整形态）、`ai.overall / findings / pending / terms / attempts / usage / truncated / readable / note / status / model / ms / error`。
- `hits[]`：`origin` 取值只剩 `ai` / `ai-direct`；`originLabel` 同步；`ai*` 字段不变。
- `summary`：`aiAssisted / aiFailed / aiHits / aiDirectHits / aiGrayFindings / aiPromptTokens / aiCompletionTokens / aiTotalTokens` 保留；`fuzzyHits` 语义改为「非确定命中数」（`!hitIsDefinite`）。

### 12.5 统计（`computeReviewSummary`）

- 状态计数（违规 / 疑似 / 通过 / 审核失败 / 待复核 / 已确认 / 误报 / 最终结论）逻辑不变，仅来源状态按新口径产出。
- 命中计数：`aiHits`（全部命中）/ `aiDirectHits` 保留；`totalHits / highHits / mediumHits / lowHits` 继续按 `hit.severity` 统计。
- tokens 累计不变（不限 `ai.status`）。
- **不再有任何 OCR 相关统计**。

---

## 13. 非功能要求

| 类别 | 要求 |
| --- | --- |
| 隐私告知 | ① 顶栏常驻琥珀色徽标「所有图片都会发送至 DeepSeek AI 审核（数据出境）」；② `AiSettingsDialog` 顶部「使用前请知悉」必须写明：**所有审核图片（压缩为 JPEG base64）都会离开本机发送至 DeepSeek**、数据出境需按公司数据安全要求评估、API Key 仅存本机浏览器且不写入任何导出文件；③ EmptyState 首屏与 README 首段不得出现「图片不上传 / 零外部请求」表述。 |
| 耗时提示 | 审核进行中进度条按张推进并显示 `第 i/n 张 · 当前文件名 · AI 审核中`；单张 90s 超时（含 1 次重试最多约 3 分钟）需在 README 与设置弹窗中说明「AI 请求通常数秒到数十秒」。 |
| 费用提示 | ① 设置弹窗写明「每张图 1 次请求（重试最多 2 次），`max_tokens: 12288`，批量审核会持续产生 token 费用」；② 详情面板与 XLSX 报告信息展示 tokens 用量；③ 待审数 ≥ 10 时二次确认（P1-7）。 |
| 可用性 | 无 Key 时**所有**审核入口给出同一套提示（toast + 打开设置弹窗），不出现「点下去没反应」；失败态必须给出中文原因与「重新 AI 审核」按钮；取消后顶栏必定复位。 |
| 性能 | 删除 ~10MB OCR 资源后首屏与首次审核应更快；`dist/` 体积应显著下降（记录前后对比）。并发 2 时注意 429。 |
| 健壮性 | `fetch` 抛错、非 2xx、非法 JSON、截断 JSON、`content_filter`、`finish_reason=length`、空内容全部有中文错误映射（沿用 v16）；卸载/移除/清空时 abort 在途请求；过期回调按 `runId` 丢弃。 |
| 兼容性 | Node ≥ 18、现代 Chrome/Edge/Firefox/Safari；`base: './'` 子路径部署仍可用（AI 请求为跨域，需 DeepSeek 放行 CORS 或自建代理）。 |
| 安全 | API Key 不写入导出文件 / 日志 / 非 DeepSeek 地址；CSV 公式注入防护保留；正则回溯防护保留。 |

---

## 14. 验收标准（Checklist）

**构建与清理**

- [ ] `package.json` 与 `package-lock.json` 中无 `tesseract.js`
- [ ] `public/` 下无 `tessdata` / `tesseract` / `tesseract-core`；`dist/` 内无 `traineddata`、`worker.min.js`、`tesseract-core*`
- [ ] `src/lib/ocr.ts`、`src/lib/ocrErrors.ts`、`scripts/e2e-ocr.mjs`、`src/lib/__tests__/ocrErrors.test.ts` 已删除
- [ ] 全局搜索 `tesseract` / `ocrErrors` / `createOcrWorker` / `shouldTriggerAi` 在 `src/` 中零命中（`matcher.ts` 注释除外）
- [ ] `npx tsc -b && npx vite build` 通过；`npm run test` 全绿

**主链路**

- [ ] 未配置 Key 时点「开始审核」/「单张审核」/「重新 AI 审核」/「生成演示图片并一键体验」→ toast + 自动打开 AI 设置弹窗，队列状态无变化
- [ ] 配置 Key 后批量审核：每张图 1 次请求，状态依次从 `待审核 → 审核中 → 违规/疑似/通过/审核失败`
- [ ] 真值表 §7.4 的 19 行各有用例（单测 + 手工或 mock 端到端）
- [ ] AI 判红线但 findings 为空（quote 为空）→ 状态为「违规」，文案为「未定位到具体表述」
- [ ] `readable=unreadable` 且无命中、overall 合规 → 状态为「审核失败」而非「通过」
- [ ] 灰度 finding：不产生命中、不改变状态；「通过」图片有灰度时 verdict 显示「另有 k 项灰度提醒」
- [ ] 转写命中低置信度（< 55）规则级别「高」→ 状态为「疑似」而非「违规」
- [ ] 同一处「转写命中（中）」与「direct（红线）」合并为一条，状态为「违规」

**交互**

- [ ] 顶栏隐私徽标恒为琥珀色「所有图片都会发送至 DeepSeek AI 审核（数据出境）」，无「图片不上传」表述
- [ ] AI 设置弹窗无「启用」「所有图片都走 AI 主审」开关；未配 Key 时顶部有警告条
- [ ] 详情面板 Tab 为「命中详情 / 转写文本 / AI 审核意见」；「转写文本」展示逐行文本并高亮命中片段
- [ ] 预览区「显示转写框」开关有效，`bbox` 全 0 的转写行不绘制
- [ ] 人工复核：确认违规 → 队列「已确认」、最终结论「违规」；撤销 → 恢复机器判定
- [ ] 取消：顶栏立即复位为「开始审核」，已完成结果保留，在途项回退「待审核」，无 console error

**规则沉淀闭环**

- [ ] AI 审核结果页点「沉淀为规则」→ 写库成功 → 当前图片立即用 AI 转写文本复验 → 状态按新口径更新，且未重新请求 AI
- [ ] 复验后「当前图片 AI 转写文本已命中 +N 处」toast 文案正确
- [ ] 无转写文本的图片沉淀规则 → toast「该图片无 AI 转写文本可复验」
- [ ] 下次审核时新规则出现在 `buildRulesPrompt` 的规则库块中

**导出**

- [ ] CSV/XLSX 总览第 11 列「审核耗时(ms)」、第 13 列「AI 转写文本」、第 17 列「AI 审核」取值正确
- [ ] 命中明细 28 列，第 13 列「转写上下文」，第 25 列只有「AI 转写 / AI 直接识别」两种取值
- [ ] JSON 无 `ocrText / ocrWords / ocrConfidence / ocrMs / ai.trigger`，`ai.quotes` 完整
- [ ] XLSX 报告信息「说明」为 v17 口径文案，tokens 3 行仍准确

**存储迁移**

- [ ] localStorage 预置 v1 / v2 载荷 + 已存 Key → 加载后为 v3 载荷（无 `enabled` / `always`），Key 仍在，能直接审核
- [ ] 载荷损坏 / 存储不可用 → 回退默认且不抛错

**文档**

- [ ] README 无「本地处理，图片不上传」「零外部请求」「tesseract」表述；含「升级说明（v16 → v17）」与数据出境告知
- [ ] README 测试章节的用例数与实际一致

---

## 15. 待确认问题

1. **转写命中「高」级别直接判违规的误判风险**：去掉 OCR 交叉校验后，AI 转写一旦出现错字/幻觉，可能把合规图片判成「违规」。是否需要为「仅由转写命中升级为违规」的图片加一个醒目标记（如「转写判定 · 建议优先复核」）以便复核排序？（默认不做，仅按 §7.4 文案区分）
2. **`readable = partial` 的处置**：本 PRD 按「未发现风险即通过」处理（真值表 #12）。是否需要把 `partial` + 无发现降级为「疑似」以提示人工看一眼？
3. **费用二次确认阈值**：P1-7 暂定 ≥ 10 张；是否按公司实际单张成本（如 `AI 累计 tokens ÷ 图片数 × 单价`）设一个金额上限阈值？
4. **`aiHits` 与 `aiAssisted` 等统计命名**：新架构下「AI 识图」已等于「审核」，报告信息与统计卡的措辞是否统一改为「AI 审核」（本 PRD 已按「AI 审核」表述，但字段名保持 `ai*` 不变以降低改动面）？
5. **v16 历史导出文件**：是否需要一份「v16 → v17 导出字段差异说明」随 README 发布（供已归档报告的阅读者对照）？

> 说明：§6 的四项已确认决策不在待确认范围内。

---

## 16. 风险与限制

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| **AI 幻觉 / 编造依据** | 编造法条、数据、认证状态，误判「红线」 | 提示词要求「不确定写待核实、不编造」；finding 保留 `pending` 待核事项；人工复核覆盖最终结论 |
| **漏判** | 模型未发现明显违规表述，图片被判「通过」 | 规则库随提示词注入（141 条）+ 转写文本本地规则复核双通道；`passed` 不等于「免检」，README 与界面明示需抽检 |
| **转写错字导致规则误命中** | 无 OCR 交叉校验，转写错字可能命中/漏命中规则 | 低置信度（< 55）命中封顶「疑似」；`exemptions` 豁免短语与容错阈值不变；命中卡片显示转写原文与置信度供核对 |
| **单点依赖** | DeepSeek 不可用 / Key 失效 / 余额不足 / 429 → 全站无法审核 | 明确错误码与中文提示；401/402 不重试直接提示；429/5xx 自动重试 1 次；无离线降级路径（已确认为产品取舍，需在 README 说明） |
| **成本上升** | 每张图必发请求 + 12288 max_tokens + 转写与 findings 并存，大批量费用显著 | tokens 采集/展示/导出；待审 ≥ 10 二次确认；`detail: low` 可选；并发默认 1 控节奏 |
| **数据出境** | 所有图片（含品牌、价格、促销文案）离开发送第三方 | 顶栏常驻琥珀色徽标 + 设置弹窗强制告知 + README 合规提示；Key 仅存本机 |
| **坐标估算偏差** | 直接识别命中框为模型 0-1000 归一化坐标换算，可能与实际位置偏离；转写行框同为估算 | 界面与导出均标注「位置由 AI 估算」；命中卡片提供原文与上下文，允许人工忽略框定位 |
| **响应不稳定** | JSON 截断 / 空内容 / `content_filter` / 非思考模式被网关忽略 | 沿用 v16：`thinking: disabled`、400/422 兼容重试、截断 JSON 兜底捞取 + `truncated` 标记、`reasoning_content` 兜底 |
| **取消竞态** | 迟到的 AI 回调把顶栏翻回「审核中」或把结果写到已移除项 | `runId` 会话令牌 + `AbortController` + 移除/清空时 `abortManualAi`（现状机制保留） |
| **Key 安全** | 公用电脑上 Key 可被他人使用 | `rememberKey=false` 仅存 sessionStorage；README 提示 |
| **口径变更带来的历史认知差** | 老用户以为「AI 命中一律疑似」 | README「升级说明」+ 设置弹窗「使用前请知悉」+ 详情面板底部提示三处同步说明新口径 |

---

## 17. 变更文件清单与架构师注意点

### 17.1 变更清单

| 文件 | 动作 |
| --- | --- |
| `package.json` / `package-lock.json` | 移除 `tesseract.js` |
| `public/tessdata` `public/tesseract` `public/tesseract-core` | 删除目录 |
| `src/lib/ocr.ts` `src/lib/ocrErrors.ts` | 删除（`loadImageElement` 先迁移，见下） |
| `scripts/e2e-ocr.mjs` | 删除（P2-2 可补 mock 版） |
| `src/lib/__tests__/ocrErrors.test.ts` | 删除 |
| `src/lib/__tests__/matcher.test.ts` | 仅替换 fixture（`buildOcrResult` → 手写 `OcrResult`），断言不变 |
| `src/lib/__tests__/audit.test.ts` | 按 §7 重写（真值表 + `hitRiskTier` + 新标签） |
| `src/lib/__tests__/aiSettings.test.ts` | 改 v3 迁移用例 |
| `src/lib/__tests__/export.test.ts` | 改列名/列值/JSON 字段用例 |
| `src/lib/__tests__/ruleSuggestion.test.ts` | `rematchItemWithRules` 改为基于 `ai.quotes` |
| `src/lib/__tests__/ai.test.ts` | 删 `shouldTriggerAi` 相关用例，其余保留 |
| `src/lib/types.ts` | 删 `ImageItem.ocr / ocrMs`、`AiTrigger`、`AiAssistResult.trigger`；注释改写（`OcrResult` 标注为「文本证据模型」） |
| `src/lib/audit.ts` | 新增 `hitRiskTier` / `deriveStatusFromAi`；`deriveStatus` 删除或保留为 `deriveStatusFromAi` 内部使用；`hitCertaintyLabel` / `STATUS_LABEL` 改文案；`hitIsDefinite` 收窄 |
| `src/lib/ai.ts` | 删 `shouldTriggerAi`、`AI_LOW_CONFIDENCE_THRESHOLD`、`trigger` 相关；`matchAiQuotes / matchAiFindings / mergeAiResults` 保留 |
| `src/lib/aiSettings.ts` | `version: 3`，移除 `enabled / always`，`isAiReady` 只看 Key，迁移逻辑 |
| `src/lib/ruleSuggestion.ts` | `rematchItemWithRules` 改为基于 `item.ai.quotes` + `deriveStatusFromAi`；返回值字段语义（`ocrHitsBefore/After` → `transcriptHitsBefore/After`，或保留字段名但注释更新） |
| `src/lib/export.ts` | §12 全部列/字段改造；`originLabel` 去 OCR 分支；报告信息「说明」重写 |
| `src/lib/files.ts` | 接收迁移来的 `loadImageElement` |
| `src/App.tsx` | 删 OCR 调度（worker/终止/竞速/噪声兜底）；`startAudit` 简化为 AI 单链路；前置 Key 校验；`rematch` 调用适配 |
| `src/components/*` | 按 §10 逐项改造 |
| `README.md` | 全量重写相关章节 + 「升级说明（v16 → v17）」 |
| `qa/*` | 依赖 OCR 的脚本/用例（`verify.mjs`、`engine.qa.test.ts`、`ai-fallback.qa.test.ts` 等）需同步调整或标注失效（不在本次 P0 验收范围，但不得在仓库里留下必然失败的脚本） |

### 17.2 最需要架构师注意的 3 点

1. **`loadImageElement` 必须从 `ocr.ts` 迁走**：`App.tsx` 的 `addFiles` 依赖它读取图片宽高（`item.width/height` 是 AI 请求与坐标换算的前提）。直接删除 `ocr.ts` 会导致入队校验与尺寸读取失效 —— 迁到 `src/lib/files.ts` 并保留导出即可。
2. **`OcrResult / OcrWord / OcrLine` 类型与 `matcher.ts` 不要动**：`buildAiOcr` 把 `ai.quotes` 包装成 `OcrResult` 喂给 `matchOcr`，坐标映射（`mapMatchToBBox` / `bboxForWordIndexes`）与全文高亮（`wordIndexes` 即 `quotes` 下标）都建立在这个结构上。删类型 = 重写整个匹配与高亮层，收益为零。
3. **状态推导的单一入口**：`deriveStatus` 目前在 3 处被调用（批量审核成功路径、手动 AI 复核、规则沉淀复验）。新口径必须统一走 `deriveStatusFromAi(ai, hits)`，**不要在任何调用点写 `if (hits.length) ...` 之类的临时判断**；同时保证 `mergeAiResults` 合并后的命中保留更高档的 `severity / aiRiskLevel`（否则「转写中 + direct 红线」会被判成疑似，直接违反 D1）。
