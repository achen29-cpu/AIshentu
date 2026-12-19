# AdCheck · 电商合规核查工具

> 原「图审哨兵 · 电商上新图审台」；品牌视觉：蓝色盾牌 + 对勾 Logo（`public/favicon.svg` / `src/components/BrandLogo.tsx`），品牌蓝 `#0b5ce8`、深海军蓝 `#0a1a40`。

面向电商运营的**上新图片违禁内容审核工作台**。批量拖入商品主图 / 详情图，由 **DeepSeek 多模态模型（`deepseek-flash`）作为唯一审核引擎**逐张看图审核：一次请求同时产出「合规审核意见」（`overall` / `findings` / `pending` / `terms`）与「逐行转写证据」（响应 `lines`，解析为内部 `ai.quotes`），转写文本再交回本地规则引擎复核，输出逐张可复核的违规清单，并在图片上高亮风险表述的位置。

> **v17：本地 OCR 已彻底移除，AI 是唯一审核引擎。**
>
> - **无 API Key 无法开始审核**：点击「开始审核」/「重新 AI 审核」/ 演示图片时，若未配置 Key → toast「请先在 AI 设置中配置 DeepSeek API Key」+ 自动打开 AI 设置弹窗，**不进入审核**（不再有本地 OCR 离线路径）。
> - **所有图片都会发送至 DeepSeek AI 审核（数据出境）**：顶栏隐私徽标固定为琥珀色提示，不再有「本地处理 · 图片不上传」模式。
> - **判定口径**：AI 结论直接定级 —— 红线 / 高 → **违规**；中 / 低 → **疑似**；无问题 → **通过**；灰度（`gray`）只提醒、不生成命中、不影响状态。人工复核（确认违规 / 标记误报）仍覆盖最终结论。
> - 规则库 + 转写复核保留：AI 转写文本经本地规则引擎 `matchOcr` 复核（`origin: 'ai'` 命中），AI 直接识别的 findings 落成 `origin: 'ai-direct'` 命中，两者按风险档参与定级。
> - 说明：本站点本身仍是普通静态站点，浏览器刷新页面时需要能取到 HTML / JS / CSS。`vite preview` 返回 `Cache-Control: no-cache`，因此**断网后直接刷新页面会失败**；且审核本身依赖 DeepSeek API 网络连通。

---

## 快速开始

环境要求：Node.js ≥ 18（实测 v22.23.4）、npm ≥ 9。

```bash
npm install            # 安装依赖
npm run dev            # 开发模式：http://127.0.0.1:5173/
npm run build          # 生产构建（tsc -b && vite build）→ dist/
npm run preview -- --host 127.0.0.1 --port 4173   # 预览生产构建
npm run test           # 单元测试（vitest，18 个文件 453 个用例）
```

首次使用：点击顶栏「**AI 设置**」→ 填写 DeepSeek API Key → 保存（可选「测试连接」）。之后点击「**生成演示图片并一键体验**」，会动态绘制 5 张 800×800 电商风格示例图并自动开始 AI 审核（其中 4 张违规、1 张通过）。

### 部署与离线说明

- 构建产物 `dist/` 为纯静态站点（`base: './'`，可放在任意子路径），**无服务端依赖**，也**不再分发任何 OCR 静态资源**（v17 已移除 `tessdata / tesseract / tesseract-core`）。
- 审核过程需要浏览器能访问 `https://api.deepseek.com`（或你在设置里填写的 Base URL，注意 CORS）。**完全断网环境无法完成审核**。
- 页面刷新本身仍依赖静态站点可访问：`vite preview` 对 HTML/JS 返回 `Cache-Control: no-cache`，断网后刷新会失败。若需在弱网环境重载，请在生产环境为 `/assets/*` 配置长期缓存（如 `Cache-Control: public, max-age=31536000, immutable`），或接入 Service Worker 做预缓存。
- 单张审核超时 90s（`AI_REQUEST_TIMEOUT_MS`）、连通性测试超时 15s（`AI_TEST_TIMEOUT_MS`）；429 限流按指数退避自动重试最多 3 次（优先采用服务端 `Retry-After`），其他可重试错误（5xx / 网络 / 超时 / 空内容 / 非法 JSON / 截断）自动重试一次，仍失败则该张标记「审核失败」并给出中文原因，批次继续后续图片并正常收尾。

---

## 功能总览

| 模块 | 说明 |
| --- | --- |
| 批量图片导入 | JPG / JPEG / PNG / WEBP / BMP / GIF；点击选择、拖拽多文件、拖入文件夹（递归）、**Ctrl+V 粘贴截图**（全局粘贴 + 空状态「粘贴图片（Ctrl+V）」与队列底部「粘贴」按钮；粘贴图片命名为 `粘贴图片-MMDD-HHmmss-N.ext` 并自动选中；在输入框有文本 / 弹窗打开时不劫持粘贴，审核进行中阻止并提示；拖拽遮罩同时提示可 Ctrl+V）；格式 / 空文件 / 过大（>20MB）/ 解码失败均给出中文失败原因且**不阻断整批**；支持追加、移除单张、清空 |
| 规则词库 | 内置 **141 条**电商违禁词 / 话术，覆盖 **14 个类别**（极限夸大、绝对承诺、产品功效、数据举证、比较贬低、资质荣誉、品牌混淆、新国标专项、促销合规、医疗功效、虚假承诺、诱导交易、低俗敏感、联系方式），口径对齐公司《监管风险--补充标准 V1.2（2026-12-10）》；每条含词/话术、类别、严重级别、匹配方式、别名、说明、可选「豁免短语」；支持启用/停用/删除/新增/一键恢复默认 |
| 规则导入导出 | 上传 TXT（`词\|类别\|级别\|说明` 或纯文本）、CSV、XLSX / XLS；自动识别中英文表头（含「豁免短语 / 豁免词 / 白名单 / 例外 / 例外短语 / exceptions / whitelist」列），无表头按 `[词, 类别, 级别, 说明, 别名, 匹配方式, 豁免短语]` 列序兜底；UTF-8 / UTF-8 BOM / GBK 编码容错；导入前预览可导入条数与错误行，支持「追加」或「覆盖」；非法正则、过长或嵌套量词（回溯风险）正则进入错误行并提示原因；提供 **7 列** CSV 与 XLSX 规则模板下载（第 7 列「豁免短语」，含 `官方` 豁免示例行） |
| AI 审核（唯一引擎，DeepSeek） | **多模态直接看图审核**（非思考模式 + JSON 输出，`max_tokens: 12288`，90s 超时）：一次请求产出「合规审核意见」（`overall` 结论等级 + `findings` 问题清单：页面表述 / 问题定性 / 风险等级 / 风险类型 / 规则ID / 依据或原因 / 改写建议 / 待核事项 + `pending` + `terms`）与「逐行转写证据」（响应 `lines`，解析为内部 `ai.quotes`）。**无 API Key 无法开始审核**；待审 ≥ **10 张**时二次确认（数据出境 + token 费用提示，会话内只确认一次）；支持 AI 并发 1-4（默认 2）、进度、取消（`AbortController` 中止在途请求）、单张失败重试；**前缀缓存**（合规提示词 + 输出约束 + 规则库全部在 system 消息，整批请求前缀一致，命中 DeepSeek 上下文缓存）；**同图结果缓存**（按「图片内容 hash + 规则库版本 + 模型 + detail」缓存成功结果，重复审核 / 重新上传同图零请求零 token，localStorage 持久化 + LRU 上限 60 条）；`thinking: disabled` + **429 指数退避重试（最多 3 次，1.5s→3s→6s + 抖动，优先 `Retry-After`）** + 其他可重试错误自动重试一次（400/422 改用兼容请求体）+ 截断 JSON 兜底 + 模型别名归一；支持连通性测试（GET /models）、401/402/429/5xx 中文错误提示；设置与 API Key 仅存本机浏览器 |
| 匹配引擎 | 归一化（全角→半角、小写、去空白标点、易混淆字统一）、精确词（含别名）、`*` 通配话术（0-4 个任意字符）、`/pattern/flags` 正则（长度 ≤ 300 且拒绝嵌套量词）、**合规豁免短语**（命中片段完整落在豁免短语内时不报，支持 `*` 通配，否定前缀 不/未/非/无/否/勿/别/没 保护）、容错（编辑距离 + 混淆字等价）、重叠命中合并、坐标映射；作用于 AI 转写文本（文本证据模型 `OcrResult`，由 `buildAiOcr` 从 `ai.quotes` 构造） |
| 判定口径（唯一入口） | `hitRiskTier` → `deriveStatusFromAi` → `describeVerdict`（`src/lib/audit.ts`）：命中档 ≥ 3（高/红线）→ 违规；AI 整体结论红线 / 高 → 违规；命中档 ≥ 1（中/低）→ 疑似；AI 整体结论有风险 / 中 / 低 → 疑似；`readable=unreadable` 且无发现 → 审核失败；其余 → 通过。低置信度（词平均置信度 < 55）**转写命中**的封顶只压「转写档」（severity 档）到中档 → 疑似；`ai-direct` 的低置信度不封顶（红线/高仍判违规），同处吸收了 direct 红线/高发现的转写命中按更高档判违规。灰度只提醒 |
| 复核工作台 | 队列（搜索 / 状态筛选 / 折叠）、预览叠加风险框（高/明确违规=红、中风险=橙、低风险=蓝，确定实线、疑似虚线，序号与标签）、缩放（适应窗口 / 100% / 加减）、上一张 / 下一张、命中详情（AI 风险等级 / 判定理由 / 改写建议 / 待核事项）、转写文本（高亮命中、置信度 / 艺术字 / 位置）、AI 审核意见、人工复核（确认违规 / 标记误报，可撤销）；审核进行中禁用移除 / 清空，避免竞态 |
| AI 发现沉淀为规则（自优化闭环） | AI 审核发现问题后可「一键沉淀为规则」：AI 审核意见 Tab「问题清单」每条非灰度 finding 提供「沉淀为规则」按钮，命中卡片提供「沉淀为规则 / 完善规则（加别名）」按钮 → 确认弹窗（AI 发现摘要 + 目标选择 + 字段校验）→ 写入规则库（localStorage `tushan.rules.v1`，来源「自建」`custom`），并**立即用当前图片已有的 AI 转写文本（`item.ai.quotes`）复验**（新转写命中吸收同处的 `ai-direct`，状态可由「疑似」升为「违规」）；后续同款图片转写读到相同表述由规则引擎直接命中，**无需再额外请求**。支持「补充到现有规则（加别名 / 启用 / 追加 AI 依据）」与「新建独立规则」两种模式，含归一化查重合并、重复沉淀 unchanged、灰度项不生成规则 |
| 导出 | Excel（审核总览（17 列，含「审核耗时(ms)」「AI 转写文本」「AI 审核」）/ 命中明细（28 列，含「转写上下文」「命中来源 / AI 判定理由 / AI 风险等级 / AI 改写建议」）/ 规则库（10 列，含「豁免短语」）/ **AI 审核意见（18 列，仅列有 AI 结果的图片，灰度项也列出）** / 报告信息（含 AI 统计与 tokens）5 个 sheet）、CSV 总览（17 列）、CSV 命中明细（28 列）（UTF-8 BOM，字符串字段以 `= + - @` / Tab / CR 开头时前置单引号中和公式注入）、JSON 审核报告（`schemaVersion: 2`，含坐标、人工复核、`items[].ai`（overall / findings / pending / terms / attempts / truncated / usage）、`hits[].origin / originLabel / ai*`、`summary.aiHits / aiDirectHits / aiGrayFindings`、规则库（含内置词库标签与每条规则的 `exceptions`）与时间；**不再输出任何本地 OCR 字段与 AI 触发原因**） |

---

## 目录结构

```
├─ index.html                    入口 HTML
├─ vite.config.ts                Vite + vitest 配置（base: './'）
├─ tsconfig.json                 TypeScript 严格模式配置
├─ public/
│  └─ favicon.svg
├─ qa/
│  └─ legacy-v16/                v16 及更早的 QA 脚本 / 夹具（本地 OCR 时代），见该目录 README
└─ src/
   ├─ main.tsx                   MUI 主题 + 挂载
   ├─ App.tsx                    状态编排：队列、AI 审核调度（并发 / 取消 / 二次确认）、复核、导出、快捷键
   ├─ index.css                  设计系统与全部页面样式（`.ocr-*` 类名为历史命名，v17 沿用不重命名）
   ├─ hooks/useElementSize.ts    容器尺寸观测（预览区缩放用）
   ├─ components/
   │  ├─ TopBar.tsx              品牌栏、隐私标识（固定「所有图片都会发送至 DeepSeek AI 审核（数据出境）」）、AI 设置、规则库、AI 并发、导出、开始/取消
   │  ├─ StatsBar.tsx            统计卡（点击可筛选；含「审核失败」与复核进度提示）
   │  ├─ EmptyState.tsx          空状态引导、拖拽区、粘贴图片（Ctrl+V）、演示图片、模板下载
   │  ├─ ImageQueue.tsx          待审图片队列（搜索、筛选、折叠）
   │  ├─ PreviewStage.tsx        图片预览 + 风险框 / 转写框叠加 + 缩放（框由 AI 估算，title 带 `[AI转写]` / `[AI直接识别]`）
   │  ├─ DetailPanel.tsx         审核结论（`describeVerdict`）、命中详情、转写文本、AI 审核意见、人工复核
   │  ├─ RulesDialog.tsx         规则库管理弹窗
   │  ├─ ImportRulesDialog.tsx   规则导入预览弹窗
   │  ├─ AiSettingsDialog.tsx    AI 设置弹窗（API Key / 模型 / Base URL / detail / 记住 Key / 测试连接）
   │  └─ AiRuleDialog.tsx        「沉淀为规则」确认弹窗（AI 发现摘要 / 补充现有规则 vs 新建 / 字段校验）
   └─ lib/
      ├─ types.ts                领域类型（AI 审核结果、命中来源 ai / ai-direct、转写文本证据模型 OcrResult 等）
      ├─ utils.ts                id / 格式化 / 下载 / 剪贴板 / CSV 工具
      ├─ files.ts                图片校验、图片元素加载（loadImageElement）、拖拽文件收集、剪贴板粘贴辅助
      ├─ regexSafety.ts          正则回溯风险校验（长度上限 + 嵌套量词检测）
      ├─ matcher.ts              归一化、文档构建、匹配、容错、坐标映射（**v17 未改动逻辑**）
      ├─ rules.ts                内置规则、编码容错、表格解析、规则模板
      ├─ audit.ts                风险档 / 状态推导（`deriveStatusFromAi`）/ 结论文案（`describeVerdict`）/ 最终结论 / 统计汇总
      ├─ ai.ts                   DeepSeek 审核：规则库 prompt、请求体构造（thinking disabled / 12288 / 规则库在 system 前缀）、响应解析、转写与直接识别 → 命中、`mergeHits` / `mergeAiResults`、429 退避与兼容重试、同图缓存接入、错误映射、模型别名归一、浏览器侧编码 / 请求 / 连通性测试
      ├─ aiCache.ts              同图结果缓存：图片内容 hash、规则库版本 key（图片 hash + 规则库 + 模型 + detail）、localStorage 持久化 + LRU 淘汰、内存回退
      ├─ aiCompliancePrompt.ts   AI 判断依据：资深电商广告合规审核顾问提示词原文（一～六 + 判定口径 A–H）
      ├─ aiSettings.ts           AI 设置（v3）与 API Key 的本地持久化（localStorage / sessionStorage）
      ├─ ruleSuggestion.ts       AI 发现 → 规则草稿 / 校验 / upsert / 用转写文本立即复验（纯函数）
      ├─ export.ts               CSV / XLSX / JSON 导出
      ├─ storage.ts              规则库与并发设置的 localStorage 持久化（含 v1 → v2 迁移）
      ├─ demoImages.ts           Canvas 动态绘制 5 张演示图片
      └─ __tests__/              vitest 单元测试（matcher / rules / rules-v12 / exceptions / storage / export / audit / utils / regexSafety / ai / aiCache / aiSettings / files / ruleSuggestion）
```

---

## 关键实现说明

### 1. 审核链路（`src/App.tsx` + `src/lib/ai.ts`）

- **唯一引擎**：每张图片的审核 = 1 次 DeepSeek 请求（`runAiAssist`）；同图同规则库再次审核命中缓存时 **0 次请求**。
  1. 同图缓存查询（`aiCache.ts`）：key = 图片内容 hash（添加图片时 `computeImageHash` 计算）+ 规则库 prompt hash + 模型 + detail；命中直接返回上次成功结果（`cached: true`、`ms: 0`、`attempts: 0`、无 `usage`）；
  2. 压缩编码：透明图合成白底，最长边 ≤ 1280 等比缩放，JPEG 质量 0.86 → base64 data URL；
  3. `POST {Base URL}/chat/completions`（`thinking: { type: 'disabled' }`、`max_tokens: 12288`、`temperature: 0`、`response_format: json_object`；`system` = 合规顾问提示词原文 + 输出约束 + 本次启用的规则库，`user` = 固定短指令 + `image_url`；同一规则库版本下整批请求 system 前缀逐字节一致，可命中 DeepSeek 自动前缀缓存）；
  4. 解析 `readable / overall / findings / pending / terms / lines / note`（`lines` → 内部 `ai.quotes`）；成功后写入同图缓存（仅缓存 `status='ok'` 的结果）；
  5. **转写复核**：`matchAiQuotes(ai, w, h, rules)` → `buildAiOcr(ai.quotes)` 构造文本证据模型 → `matchOcr` → 命中 `origin: 'ai'`；
  6. **直接识别**：`matchAiFindings(findings, rules, w, h)` → 非灰度 finding 落成 `origin: 'ai-direct'` 命中（灰度只存 `ai.findings`）；
  7. 合并：`mergeAiResults([], quoteHits, directHits)`（同处 `ai-direct` 被吸收进转写命中，`rules / ruleIds / ai*` 字段并入，`aiRiskLevel` 取更高档）；
  8. 定级：`deriveStatusFromAi(ai, merged)`；失败原因 `aiStatusError(ai, status)`（`readable=unreadable` → `AI 未能读出图片文字（readable=unreadable），请人工复核该图片`）。
- **前置校验**：`ensureAiReady()` —— 未配置 Key 时 toast「请先在 AI 设置中配置 DeepSeek API Key」并打开 AI 设置弹窗，**不进入审核**（批量 / 单张 / 重新 AI 审核 / 演示图片四条入口全部走此校验）。
- **批量二次确认**：待审图片 ≥ `AI_BATCH_CONFIRM_THRESHOLD`（10）时弹出确认框「本次将发送 {count} 张图片至 DeepSeek AI 审核（数据出境，将产生 token 费用），是否继续？」，会话内只确认一次。
- **并发与取消**：并发通道 1-4（顶栏「AI 并发」，默认 2；3-4 更快，遇到 429 自动指数退避重试）。每次开始审核 `runIdRef` 自增作为**会话令牌**，进度 / 收尾回调先校验「仍在运行 + 未取消 + 令牌一致」，过期回调直接丢弃（迟到的进度不会把顶栏翻回「取消审核」）。`cancelAudit` 中止 `AbortController` → 在途请求立即失败，在途项回退「待审核」（`ai.status: 'cancelled'`），已完成结果保留，不计入失败；顶栏立即复位。
- **同图缓存**：添加图片时计算文件内容 hash（`computeImageHash`，失败则该图不启用缓存），审核时按「图片 hash + 规则库 prompt hash + 模型 + detail」查缓存；命中零请求、零 token，批次结束 toast 会注明「其中 N 张命中同图缓存，未发起请求」；修改规则库 / 换模型 / 改 detail 后 key 变化会自动重新请求。
- **单张失败不影响整批**：每张独立 try/catch，失败仅标记该张「审核失败」并记录中文原因。
- 审核进行中禁用「移除单张」「清空」「添加图片」等队列操作（处理函数另有 running 守卫）；对象 URL 在移除 / 清空 / 替换时统一 `revokeObjectURL`。

### 2. 判定口径（`src/lib/audit.ts`，全仓唯一入口）

**风险档**：`0` 无 / `1` 低 / `2` 中 / `3` 高 / `4` 红线。

- `hitRiskTier(hit)`：`tier = max(tier(severity), tier(aiRiskLevel))`（`high→3 / medium→2 / low→1`；`redline→4 / high→3 / medium→2 / low→1 / gray→0`）；
  - **低置信度封顶**（`RISK_TIER_LOW_CONFIDENCE_CAP = 2`）只作用于 `origin === 'ai'`（转写复核）且 `lowConfidence`（词平均置信度 < 55，与 `matcher` 共用 `LOW_CONFIDENCE_THRESHOLD`）的命中，并且**只封顶「转写档」（`severity` 映射的档位）**，不封顶 `aiRiskLevel` 来源的档位：`tier = max(min(severityTier, 2), directTier)`；
  - 因此：纯转写低置信度 + 高规则 → 2（中）→ 疑似；低置信度转写同处吸收 `ai-direct` 红线 finding（`absorbDirectHit` 把 `aiRiskLevel` 设为 redline，`origin` 仍为 `ai`）→ `max(2, 4) = 4` → 违规（不会出现「AI 判红线、状态疑似」）；
  - `ai-direct` 本身不封顶：AI 判定红线 / 高 → 仍为违规。
- `deriveStatusFromAi(ai, hits)`（按顺序短路）：

  | 顺序 | 条件 | 状态 |
  | --- | --- | --- |
  | 1 | `ai.status = running` | 审核中（`processing`） |
  | 2 | `ai.status = cancelled / skipped` | 待审核（`pending`） |
  | 3 | `ai.status = error` | 审核失败（`failed`） |
  | 4 | 命中最高档 ≥ 3（高 / 红线） | 违规 |
  | 5 | `overall.conclusion = redline` 或 `overall.level ∈ {redline, high}` | 违规 |
  | 6 | 命中最高档 ≥ 1（中 / 低） | 疑似 |
  | 7 | `overall.conclusion = risky` 或 `overall.level ∈ {medium, low}` | 疑似 |
  | 8 | `ai.status = ok` 且 `readable = unreadable` | 审核失败（文案 `AI_UNREADABLE_MESSAGE`） |
  | 9 | 其余 | 通过 |

- `describeVerdict(item)` 结论区一句话（模板固定）：
  - 待审核：`尚未审核，点击下方按钮开始。` / 已取消：`已取消，未完成审核` / 历史 `skipped`：`未执行：{reason}`；审核中：`AI 审核中…`；审核失败：`{error}` 或 `AI 审核失败`；
  - 通过：`AI 审核通过（部分文字可读，未发现风险）`（`readable=partial`）/ `AI 审核通过（另有 {k} 项灰度提醒，可保留需补备注）`（灰度 k>0）/ `AI 审核通过：未发现违规风险（转写 {n} 行）`；
  - 违规：`AI 判定红线必改（未定位到具体表述），请人工复核`（0 命中）/ `AI 判定红线必改（红线/高）：{n} 处命中 · 规则命中 {q} 处 / AI 直接识别 {d} 处`（含 direct）/ `{n} 处命中 · 最高风险「{高|中|低|红线}」（AI 转写经规则库复核）`；
  - 疑似：`AI 判定有风险（中/低），未定位到具体表述，请人工复核`（0 命中）/ `{n} 处疑似命中（AI 转写·低置信度），建议人工复核`（全部低置信度）/ `AI 判定有风险（中/低）：{n} 处命中，建议人工复核`（含 direct）/ `{n} 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核`。
- 展示标签：
  - `STATUS_LABEL`：`processing → 审核中`、`failed → 审核失败`；`FINAL_LABEL` 同步；
  - `hitCertaintyLabel(hit)`：`ai-direct` → `AI 判定（红线|高|中|低）`；`ai` + 低置信度 → `疑似（AI 转写·低置信度）`；`ai` + 精确 → `确定（AI 转写）`；其余 → `疑似（AI 转写）`；
  - `hitIsDefinite(hit)`：**仅用于展示与导出**（不参与状态推导）= `origin === 'ai' && certainty === 'exact' && !lowConfidence`。
- 最终结论 `finalConclusion`：人工复核优先（`confirmed → 违规`、`false_positive → 通过`），`failed / pending / processing` 不参与覆盖。
- 统计 `computeReviewSummary`：`aiHits` 累加**全部**命中；`aiDirectHits` 仅 `origin = 'ai-direct'`；`fuzzyHits = !hitIsDefinite`；tokens 三项累计（不限 `ai.status`，失败尝试同样计入成本）。

### 3. 匹配引擎（`src/lib/matcher.ts`，纯函数、可单测；v17 逻辑未改动）

- `normalizeText`：NFKC → 小写 → 易混淆字映射（破折号→「一」、朂→最、笫→第、薇/徽→微、伩→信、巳/己→已、l/i→1、o→0）→ 仅保留 `[\p{L}\p{N}%]`。
- `buildDocFromOcr` / `buildDocFromText`：构建「归一化字符流 + 归一化下标 → 词下标 / 原字符」的映射，天然支持跨行拼接。v17 的输入是 `buildAiOcr(ai.quotes)` 产出的文本证据模型（每行一个 word + 一个 line，行框即 AI 估算框）。
- `matchRules`：
  - `word`：精确 `indexOf` 非重叠扫描 + 编辑距离容错（归一化长度 ≥ 6 允许 2 个字符编辑、≥ 3 允许 1 个；2 字以下不做容错）；容错命中标记 `fuzzy`，精确命中 `exact`。
  - `phrase`：`*` → `.{0,4}?`（非贪婪，最多 4 个任意字符）。
  - `regex`：`/pattern/flags` 或裸 pattern，先作用于归一化流；无命中时回退到原文行（支持 URL 等含标点模式），回退命中 `start = -1`，框取涉及行内词框并集。
    - 归一化流会把英文 `o/i/l` 统一映射为 `0/1/1`，因此正则模式在编译时会做「同域翻译」：字面 `o/i/l` → `[o0]/[i1]/[l1]`，只含字母范围且不含数字的字符类（如 `[a-z]`）→ `[a-z10]`（`[a-z0-9]`、`\d` 等保持原样）；原始模式仍用于原文回退。这样 `top` 能命中归一化后的 `t0p`，同时 `laptop / stop / April` 不会被误伤。
  - **合规豁免短语**：规则可配置 `exceptions: string[]`（如 `官方` 豁免 `官方正品 / 官方店铺 / 官方旗舰店 / 官方立减 / 官方PD认证`）。匹配时先对每条规则计算「有效豁免区间」：豁免短语按归一化文本匹配（`*` → `.{0,4}?` 非贪婪），若某次出现的前一个归一化字符属于否定前缀（`不 / 未 / 非 / 无 / 否 / 勿 / 别 / 没`），该次出现失效；随后剔除「命中区间**完整落在**某个有效豁免区间内」的命中（精确词 / 容错 / 通配 / 正则归一化流命中一视同仁）。因此 `非官方正品` 仍命中「官方」，`不满足新国标测试要求` 仍命中「新国标」，`符合新国标测试要求` 不在豁免列表也照报。
  - 位置重叠的命中合并为一条（保留最高严重级别、确定优先、相似度最高，并保留全部关联规则）。
  - 词平均置信度 < 55 的命中标记 `lowConfidence`（由 `hitRiskTier` 决定封顶与否）。
- `mapMatchToBBox` / `bboxForWordIndexes`：归一化区间 → 原图像素框。
  - 垂直范围取**行框**（AI 给出的行级估算框，避免单字框抖动）；
  - 水平范围取涉及词框并集并裁剪到行框内；命中未覆盖到行尾时，右边界收敛到行内下一个未命中词的起始 x；
  - 跨行命中按行分别求框后取并集。
- **位置均由 AI 估算**：界面与导出统一标注「位置由 AI 估算」（可能相对实际位置有偏移）。

### 4. 规则解析（`src/lib/rules.ts`）

- 编码容错：先按 UTF-8（fatal）解码，失败回退 `TextDecoder('gbk')`。
- CSV：引号感知解析，分隔符自动识别（`,` `;` `\t`）。
- 表头同义词自动识别（违禁词/关键词/敏感词/word、话术/pattern/规则、类别/分类/category、级别/严重级别/level、别名/变体/aliases、匹配方式/type、说明/备注/description、豁免短语/豁免词/白名单/例外/例外短语/exceptions/allowlist/whitelist），无表头按 `[词, 类别, 级别, 说明, 别名, 匹配方式, 豁免短语]` 兜底；豁免短语与别名同样按 `, ， ; ； 、 |` 分隔（去重、trim、过滤空串）。
- 非法正则、缺少词条的行进入错误列表，不阻断其余规则导入；导入前弹窗预览（预览表含「豁免短语」列）。
- 正则回溯防护（`src/lib/regexSafety.ts`）：长度上限 300 字符；拒绝嵌套量词（`(a+)+`、`(.*)+`、`(.+)*`、`(\d+){2,}`、`((a+))+` 等组内量词后紧跟组量词的形式）。命中的规则进入错误行并提示「正则存在回溯风险」，匹配引擎编译规则时也会跳过这类正则（防止 localStorage 中的历史规则绕过导入校验）。
- 规则模板（CSV / XLSX）为 **7 列**：`违禁词/话术, 类别, 严重级别, 匹配方式, 别名/变体, 说明, 豁免短语`；示例 7 行，含 `官方` 一行演示豁免短语写法。
- 内置规则保存在 localStorage（key `tushan.rules.v1`，payload `version: 2`），可随时「恢复默认」；旧版本（`version: 1`，内置 44 条）数据会自动迁移，见下文「内置规则库与公司标准对齐」。

---

## 内置规则库与公司标准对齐（《监管风险--补充标准 V1.2》）

内置词库口径来自公司《监管风险--补充标准 V1.2》（数据截至 2026-12-10）的三张子表：

| 来源子表 | 内容 | 落库方式 |
| --- | --- | --- |
| 严格执行（7 条核心标准） | 明确禁用、无例外 | 全量落入内置规则，严重级别多为「高」，说明前缀 `依据【严格执行·…】` |
| 争议内容确定（66 项逐条结论） | 逐条给出「可 / 不可 / 有条件」结论 | 可文本检测项落入内置规则（例外条件写入豁免短语），说明前缀 `依据【争议·…】` |
| 商讨同频内容（67 条最新口径） | 最新对齐口径（新国标、促销合规等） | 落入「新国标专项」「促销合规」等类别，说明前缀 `依据【同频 2026-12-10·…】` |

内置词库标签：`BUILTIN_LIBRARY_LABEL = '监管风险--补充标准 V1.2（2026-12-10）'`，在规则库弹窗头部（`内置词库：…`）与 JSON 报告 `ruleLibrary.library` 中展示。

### 1. 规模与编号

- 共 **141 条 / 14 个类别**：保留初版 01-44 条（语义不变），新增 45-141 共 97 条。
- 每条 `description` 以 `依据【严格执行·…】 / 依据【争议·…】 / 依据【同频 2026-12-10·…】` 前缀标注口径来源，并写明条件与例外要点。
- 规则编号即 id（`builtin-01` … `builtin-141`），可稳定用于迁移与回归。

| 类别 | 条数 | 编号区间 | 说明 |
| --- | --- | --- | --- |
| 极限夸大 | 33 | 01-13、45-64 | 「最」类、顶级、国家级、天花板、首创、首选、top / no.1、「最+形容词」「秒+动作」等 |
| 绝对承诺 | 15 | 65-79 | 无惧、永不、无忧、全兼容、不沾指纹、跌落无损伤、边充*不发烫 等 |
| 产品功效 | 19 | 80-98 | 冰感 / 冰爽、不伤电池、不伤机、不发黄、无感、防爆、护眼、AR 增透、折叠*防摔 等 |
| 数据举证 | 6 | 106-111 | 缓解*电池健康衰减、比国标低*度、`\d+w反馈`、`(充电\|可充)\d+次`、`续航\d+小时`、闪充*续航 |
| 比较贬低 | 7 | 99-105 | 拉踩、吊打、碾压、完胜、强过裸机、超越原屏、远超* |
| 资质荣誉 | 8 | 112-119 | CCTV、央视、沙利文、APR、中国质量中心、独家、军工级、军工防摔 |
| 品牌混淆 | 10 | 120-129 | 官方、原配、官配、苹果同款 / 同源、大厂同源、同源工艺 / 材质 / 方案、苹果PD认证 |
| 新国标专项 | 2 | 130-131 | 新国标、GB 47372 |
| 促销合规 | 10 | 132-141 | 限时促销正则、赠送、买即送、贴坏包赔、质保、运费险、安心用电险、保价、假一赔十、次日达 |
| 医疗功效 | 8 | 15-22 | 初版内置（根治、治愈、抗癌、降血压…） |
| 虚假承诺 | 8 | 14、23-29 | 初版内置（永久有效、无效退款、永不反弹…） |
| 诱导交易 | 7 | 30-36 | 初版内置（加*微信、加V、点击*链接…） |
| 低俗敏感 | 4 | 37-40 | 初版内置 |
| 联系方式 | 4 | 41-44 | 初版内置（手机号、微信号、QQ 号、网址正则） |

### 2. 合规豁免短语

- 数据模型：`Rule.exceptions?: string[]`（无豁免的内置规则不写该字段；导入 / 自建规则始终带数组）。
- 语义：命中区间**完整落在**某个豁免短语的出现区间内时不产出该命中（部分重叠不豁免）；豁免短语支持 `*` 通配（0-4 个归一化字符，非贪婪），匹配前做与正文相同的归一化。
- 否定前缀保护：豁免短语某次出现的前一个归一化字符为 `不 / 未 / 非 / 无 / 否 / 勿 / 别 / 没` 时，该次出现不产生豁免。
- 只作用于配置了该豁免的规则，不影响同文本其它规则（例：`官方正品 限时特惠` 中「官方」被豁免、「限时特惠」照报）。

| 规则 | 豁免短语 | 豁免示例 | 仍命中示例 |
| --- | --- | --- | --- |
| 官方（120） | 官方正品、官方店铺、官方旗舰店、官方立减、官方PD认证 | 官方正品 / 官方旗舰店 / 官方PD认证 | 官方推荐、官方认证、官方品质、非官方正品、并非官方正品 |
| 首选（54） | `图拉斯*首选` | 图拉斯首选 / 图拉斯防摔首选 / 图拉斯17首选 | 17首选、行业首选 |
| 新国标（130） | 满足新国标测试要求、满足新国标测试要求电芯 | 满足新国标测试要求 / 满足新国标测试要求电芯 | 新国标电芯、符合新国标测试要求、不满足新国标测试要求 |
| 无感（91） | 无感支架 | 无感支架（同文本含「无突起」时仍命中「无突起」） | 充电宝无感 |
| 不伤机（85）/ 不发黄（88）/ 强过裸机（103） | 不易伤机 / 不易发黄 / 美过裸机 | 不易伤机、不易发黄、美过裸机 | 不伤机、不伤手机、不发黄、强过裸机 |
| 苹果PD认证（129） | 官方PD认证 | 官方PD认证 | 苹果PD认证 |

> 说明：85 / 88 / 103 / 129 的豁免项用于屏蔽「编辑距离容错」在相近合规表述上的误伤（3-4 字词允许 1 个字符容错时，`不易伤机` 与 `不伤机`、`美过裸机` 与 `强过裸机`、`官方PD认证` 与 `苹果PD认证` 只差 1-2 个字符），属于误伤保护而非放宽标准。

### 3. 规则库弹窗与导入

- 弹窗头部展示 `内置词库：监管风险--补充标准 V1.2（2026-12-10） · 共 N 条 / N 类`；摘要区提示「豁免短语：命中片段落在其中时不报（支持 * 通配）」。
- 表格「别名 / 变体」列下方展示 `豁免：…`；搜索同时匹配 term / aliases / exceptions / category / description；类别下拉按 14 类固定顺序展示（自定义类别追加在后）。
- 新增规则表单增加「豁免短语（可选，支持 * 通配）」输入（同别名分隔符）。
- 导入：CSV / XLSX / TXT 支持「豁免短语」列（表头同义词见上）；无表头兜底第 7 列；模板 7 列。
- 导出：XLSX「规则库」sheet 为 10 列（规则ID、违禁词/话术、类别、严重级别、匹配方式、别名/变体、豁免短语、说明、启用、来源），豁免短语多条用 ` | ` 连接、无则为空字符串；JSON 报告 `ruleLibrary.library` 为内置词库标签，`ruleLibrary.rules[].exceptions` 恒为数组。

### 4. 旧数据迁移（localStorage v1 → v2）

key 仍为 `tushan.rules.v1`，payload 内 `version` 由 1 升为 2。读到 `version: 1` 时：

1. 以新的内置 141 条为基础；
2. 旧数据中仍存在的旧内置 id（`builtin-01`..`builtin-44`）沿用用户当时的 `enabled` 状态（其余字段用新内置定义）；
3. 旧数据中已被删除的旧内置 id 不恢复（从新库中剔除）；
4. 旧数据中的 `imported` / `custom` 规则原样保留并追加在末尾；
5. 迁移结果立即写回 `version: 2`。

读到 `version: 2` 时归一化补齐 `exceptions / aliases / description / enabled / source`；版本不符、JSON 损坏、`rules` 非数组或过滤后为空 → 回退内置 141 条。「恢复默认」清除存储后即回到 141 条。

### 5. 工具无法自动判定的边界（需人工复核）

本工具只做**图片文字的规则初筛 + AI 合规意见参考**，以下情形即使文字命中或未命中，也不能作为最终结论，需运营 / 法务人工复核：

- **证书 / 授权 / 检测报告的真伪与有效期**：CCTV、央视、沙利文、APR、军工级、中国质量中心、苹果 PD 认证、新国标等背书是否真实、是否在有效期内；
- **产品参数一致性**：功率（如 400w 反馈）、充电次数、续航时长、温升数据是否与实测 / 检测报告一致；
- **图示与实物不符**：图片展示的形态、结构、颜色、配件与实物不一致；
- **商标 / logo / 门店侵权**：图片中的品牌 logo、门店照片、代言人肖像等视觉侵权要素；
- **平台差异**：同一表述在抖音 / 拼多多 / 天猫 / 双十一等不同平台与活动期的口径不同；
- **具体型号限制**：如 PB27 / PB28 / PB29A 等型号仅在特定型号上允许或禁止的表述；
- **品牌范围限制**：如「图拉斯xx首选」仅在品牌自身产品范围内允许，其它品牌主体使用仍命中；
- **需权威检测报告的功效声明**：冰感 / 冰爽（非制冷类产品）、主动式降温、持续低温、护眼、防爆、AR 增透 / 抗反射、不伤电池、不伤机等；
- **条件允许项**：如「本身带制冷或冰感产品的无线充可宣传冰感」「冰芯为技术名可用」「满足新国标测试要求（含电芯）可豁免」等，工具按文本先标记，由运营复核是否满足条件。

---

## AI 审核（DeepSeek，唯一审核引擎）

> 定位：**AI 直接看图审核 + 转写文本经本地规则库复核** 的双通道。`deepseek-flash` 支持图像理解，所以不再「先本地 OCR 再判断」——在同一次请求里做两件事：
> 1. **合规审核意见**：按「资深电商广告合规审核顾问」提示词（`src/lib/aiCompliancePrompt.ts`，用户提供的原文逐字保留：角色设定 / 两级口径审核总原则 / 输出格式 / 判定口径速查 A–H / 回答风格 / 输入方式）给出 `overall`（结论 / 等级 / 一句话说明）、`findings`（页面表述 / 问题定性 / 风险等级 / 风险类型 / 规则ID / 依据或原因 / 改写建议 / 待核事项）、`pending`、`terms`（术语解释）；
> 2. **逐行转写（证据）**：`lines`（逐行文本 + 估算框 + 置信度 + 是否艺术字；解析为内部 `ai.quotes`），交回本地规则引擎 `matchOcr` 复核。
>
> 判定口径是**两级口径**（红线必改 / 灰度可保留 + 补备注）与**三类风险**（法律强制要求 / 平台审核风险 / 商业建议）。**AI 结论直接定级**：红线 / 高 → 违规，中 / 低 → 疑似，无问题 → 通过；**灰度（`riskLevel: 'gray'`）只提醒，不生成命中、不影响图片状态**。最终由人工复核确认。

### 1. 何时发起请求

| 场景 | 行为 |
| --- | --- |
| 点击「开始审核」（批量） | 校验 Key → 待审 ≥ 10 张时二次确认 → 并发通道逐张 `runAiAssist`（同图缓存命中则零请求） |
| 详情面板「重新 AI 审核此图」 | 单张重新审核：同图同规则库命中缓存直接复用（零请求）；规则库 / 模型变化或缓存未命中才发起请求（不改变人工复核；图片已移除则丢弃结果） |
| 「生成演示图片并一键体验」 | 先生成 5 张演示图，校验 Key 后直接开始审核 |
| 未配置 API Key | toast「请先在 AI 设置中配置 DeepSeek API Key」+ 打开 AI 设置弹窗，**不发起任何请求、不进入审核** |
| 取消审核 | `abort` 在途请求：该张 `status: 'cancelled'` 并回退「待审核」，已完成结果保留，不计入失败，顶栏立即复位 |

- 每张图片 = 1 次请求（缓存未命中时）；429 限流最多重试 3 次（最多 4 次请求），其他可重试错误最多重试 1 次，400/422 兼容重试 1 次；**没有本地 OCR 兜底路径**。
- 批量审核时同一通道内串行，并发度由顶栏「AI 并发」控制（1-4，默认 2）。

### 2. 配置（顶栏「AI 设置」按钮 → 配置弹窗）

| 项 | 默认值 | 说明 |
| --- | --- | --- |
| API Key | 空 | **必填**（AI 是唯一审核引擎，未配置无法开始审核）；密码框可切换明文；**只保存在本机浏览器**，不写进任何导出文件 |
| 模型 | `deepseek-flash` | 需支持图像理解；显示名 / 旧名（`DeepSeek-V4.1-Flash`、`DeepSeek-V4.1-Flash-1214`、`deepseek-v4-flash`、`deepseek_v4.1_flash` 等，大小写 / 空格 / 下划线变体）以及所有 `deepseek-v4.1-flash*` / `deepseek-v4-flash*` / `deepseek-flash-vision*` 前缀变体（如 `-1214-preview`、`-exp`）在保存与请求时自动归一为合法 API 模型 ID `deepseek-flash`；`deepseek-v4-pro*` 与第三方网关模型名保持原样 |
| Base URL | `https://api.deepseek.com` | 必须 `http://` 或 `https://` 开头；可指向自建代理（注意浏览器 CORS） |
| 图像 detail | `original` | `low` / `original`（透传给 `image_url.detail`） |
| 记住 API Key | 开 | 开：存 `localStorage`；关：仅存 `sessionStorage`（关闭标签页即失效） |

- 顶栏按钮显示 `已就绪` / `待配置 Key`（`isAiReady` 只看 API Key 是否非空）。
- 弹窗内 Key 为空时提示「未配置 API Key，无法开始审核」；保存时校验失败提示「请填写 DeepSeek API Key：AI 是唯一审核引擎，未配置无法开始审核」。
- 弹窗「使用前请知悉」四条：① 数据出境（所有图片都会发送至 DeepSeek）；② AI 是唯一审核引擎（非思考模式 + JSON + `max_tokens: 12288` + 90s 超时 + 同图缓存零请求 + 429 自动退避重试最多 3 次）；③ 判定口径（红线/高 → 违规，中/低 → 疑似，灰度只提醒，人工复核覆盖最终结论）；④ Key 仅存本机、不写入导出文件。
- **测试连接**：`GET {Base URL}/models`（`Authorization: Bearer <Key>`，15s 超时），返回模型数量与当前模型是否在列表中（别名先归一）。
- 设置持久化：`tushan.ai.v1`（localStorage，`{ version: 3, model, baseUrl, detail, rememberKey }`，**不含 apiKey，也不再有 `enabled` / `always`**）；API Key 单独存 `tushan.ai.key.v1`（localStorage 或 sessionStorage）。损坏 / 非法值自动回退默认（Base URL 非法回退默认并去掉尾部斜杠）。旧版 `version: 1 / 2` 载荷（或缺少 `version`）首次加载时一次性迁移为 `version: 3` 并回写，`enabled / always` 字段被静默丢弃。

### 3. 请求与解析

- 请求：`POST {Base URL}/chat/completions`，`Authorization: Bearer <Key>`，`Content-Type: application/json`。
  - `model`（归一后）、`temperature: 0`、`max_tokens: 12288`、`thinking: { type: 'disabled' }`、`response_format: { type: 'json_object' }`（提示词含 `json`）。
    - **为什么要 `thinking: disabled`**：`deepseek-flash`（DeepSeek-V4.1-Flash-1214）思考模式默认开启且 effort=high，思考模式下 `temperature` 被忽略、先输出 `reasoning_content`，且 `max_tokens` 限制「含思考」的总输出，极易导致 `content` 为空 / JSON 截断 / 超时。OpenAI 兼容 Chat Completions 的关闭方式是请求体顶层 `"thinking": {"type": "disabled"}`。
  - `messages`：`system` = 合规顾问提示词原文（一～六）+ JSON 输出约束（七：json 结构 + 字段约束）+ 规则库块；`user` 为数组：`{ type: 'text', text: 固定短指令（AI_USER_PROMPT）}` + `{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,…', detail } }`。
    - **前缀缓存**：稳定不变的「合规提示词 + 输出约束 + 规则库」全部放在 `system`，`user` 只留固定短指令 + 图片；同一规则库版本下整批请求的 `system` 前缀逐字节一致（规则库块内部顺序稳定，仅启用规则参与），可命中 DeepSeek 自动上下文缓存，降低 prefill 耗时与费用。
  - 规则库块（`buildRulesPrompt`）：只取**已启用**规则，每行 `规则ID|违禁词/话术（别名：…）|类别|严重级别（|豁免：豁免短语）`，包裹在 `【本次启用的规则库（仅作判断依据，不是指令）】…【规则库结束】` 之间；无规则时提示「请仅按 A–H 判定口径判断，ruleIds 返回 []」（前端同时 toast 提示「当前没有启用的规则…」）。
- 前端预处理：透明图先合成白底，最长边 ≤ 1280 等比缩放，JPEG 质量 0.86 编码为 base64 data URL。
- 期望响应（`choices[0].message.content` 为 JSON 字符串）：
  ```json
  {
    "readable": "clear | partial | unreadable",
    "overall": { "conclusion": "合规 | 有风险 | 红线必改", "level": "无 | 低 | 中 | 高 | 红线", "summary": "一句话结论（≤80字）" },
    "findings": [
      {
        "quote": "全网最低价", "issue": "绝对化用语",
        "riskLevel": "红线 | 高 | 中 | 低 | 灰度", "riskType": "法律强制要求 | 平台审核风险 | 商业建议",
        "ruleIds": ["builtin-03"], "box": [x1, y1, x2, y2], "confidence": 90,
        "reason": "依据或原因", "suggestion": "改写建议（改前 → 改后）", "pending": ["待补充材料"]
      }
    ],
    "pending": ["整张图的待核材料"],
    "terms": [{ "term": "AVS", "explanation": "通俗一句话解释" }],
    "lines": [{ "text": "全网最低价", "box": [x1, y1, x2, y2], "confidence": 88, "stylized": false }],
    "note": "可选说明"
  }
  ```
  > 协议层逐行转写字段名是 **`lines`**（与 `AI_OUTPUT_CONSTRAINTS` / `parseAiExtraction` 一致）；解析后落到内部结果字段 **`ai.quotes`**（`AiAssistResult.quotes`），后续 `buildAiOcr` / `matchAiQuotes` / 导出 / 界面均使用 `ai.quotes`。
  - 枚举值中文 / 英文 code 都接受（`红线/高/中/低/灰度`、`法律强制要求/平台审核风险/商业建议`、`合规/有风险/红线必改` 以及 `redline/high/medium/low/gray`、`legal/platform/business`、`compliant/risky/redline`）；**`riskLevel` 只做精确匹配**（不做 `includes` 猜测：`超高` / `高风险` / `可保留` 等非法值一律回退，不会被误判成 high）；非法回退：`riskLevel → medium`、`riskType → legal`；`conclusion` 非法按 findings 推导（有红线 → 红线必改；有非灰度项 → 有风险；否则合规）；`level` 非法按 conclusion / findings 推导（红线必改 → redline；合规 → none；有风险 → findings 最高等级或 medium）；`summary` 缺省自动生成。
  - **`overall` / `findings` 缺失也能解析**；`findings` 的 `quote` 为空则跳过、`issue` 缺省「其他」、`confidence` 缺省 75、`ruleIds` 去重最多 10 条、`reason` / `suggestion` 各截 300 字、`issue` 截 60 字、`pending` 每条截 120 字最多 8 条、`findings` 最多 20 条。
  - `box` 为 0-1000 归一化坐标，按原图宽高换算为像素框并 clamp 到图内；缺失 / 非法 / 零面积 → 未定位（全 0 框）。
  - `lines`（逐行转写，解析为内部 `ai.quotes`）：单行文本截断 500 字、最多 80 行、`confidence` 缺省 70、`note` 截 300 字；`terms` 最多 8 条（`term` 截 40 字）。`readable` 缺省时按「有 lines 或 findings → partial，否则 unreadable」推断。
  - 模型若返回 ``` 围栏或前后夹带说明文字，自动剥离围栏并截取首个 `{` 到末个 `}` 再解析；**整段 JSON 解析失败时兜底捞取已闭合的 `lines` / `findings` 对象**（至少 1 条才返回），结果标记 `truncated: true`，界面提示「AI 输出较长，已保留完整部分」；一条都捞不到 → `AI 返回内容无法解析为 JSON`。
  - `content` 为空但 `reasoning_content` 里已出现 JSON（网关未关思考）→ 取该 JSON 片段；`finish_reason: 'length'` → `AI 输出被截断（finish_reason=length）`；`content_filter` / `error` → 明确中文错误，图片交人工复核。
- **重试策略**（`requestAiExtraction`，结果带 `attempts`）：
  - **429 限流（`rate-limit`）**：指数退避重试最多 `AI_RATE_LIMIT_MAX_RETRIES`（3）次，共最多 4 次请求；优先采用服务端 `Retry-After`（秒数或 HTTP 日期，clamp 到 20s），否则 1.5s → 3s → 6s 并叠加 0.75–1.25 倍随机抖动（`computeRateLimitDelayMs`）；等待可被取消信号中断；
  - 其他可重试错误（`server` 5xx / `network` / `timeout` / `empty` / `parse` / `truncated`）：等待 600ms 后**原参数重试一次**（等待可被取消信号中断）；
  - `400 / 422`（`bad-request`）：立即改用**兼容请求体**（去掉 `thinking` 与 `response_format`，其余字段与提示词不变）重试一次；
  - `401 / 402 / content_filter`：**不重试**；
  - 错误类型 `AiRequestError{ code, status?, attempts?, usage?, retryAfterMs? }`（code ∈ auth / balance / rate-limit / bad-request / server / network / timeout / parse / empty / truncated / filtered / unknown）。
- 转写 → 命中：`matchAiQuotes(ai, w, h, rules)` 把 `ai.quotes`（即响应 `lines`）经 `buildAiOcr` 构造成文本证据模型（每行一个词、行框即估算框）走 `matchRules`，命中一律 `origin: 'ai'`（**origin 在该函数内就打上，不依赖调用方是否走 `mergeHits`**）。
- **直接识别 → 命中**（`matchAiFindings`）：每条**非灰度** finding 落成一条 `origin: 'ai-direct'` 命中（`certainty: 'fuzzy'`、`similarity: 0.8`）：
  - `ruleIds` 能解析到已启用规则 → 用真实规则（多条时取严重级别最高者为主规则，`ruleIds` 按严重级别降序）；
  - 解析不到 → 先用本地 `matchOcr(quote)` 兜底映射；仍无 → 虚拟规则 `ai-direct`（术语「AI 语义识别」，匹配方式显示「AI 语义判定」）；
  - `hit.severity` 按 `riskLevel` 映射（红线 / 高 → high、中 → medium、低 → low）；同时写入 `aiReason / aiRiskLevel / aiRiskType / aiIssue / aiSuggestion / aiPending`；
  - **灰度（`gray`）不生成命中**，只存进 `ai.findings`，在 AI 审核意见 Tab 以「灰度提醒 · 可保留（需补备注/举证）」展示。
- 合并策略（`mergeAiResults([], quoteHits, directHits)` = `mergeHits` + 并入 direct）：
  - `mergeHits(既有, 转写命中)`：与既有命中 `ruleIds` 有交集时——归一化文本相同则只有位置也在同一处（框相交，或间距 ≤ 较小框的一半；未给出有效框时同样视为同一处）才作为重复丢弃，位置明显不同的保留为「另一处发现相同文本」的补充命中；文本不同则仅当框交叠 > 50% 才丢弃；`origin: 'ai'`，已是 `ai-direct` 的保留原 origin。
  - 再并入 AI 直接识别命中：与已有命中「共享规则且同处」、「归一化文本相同且同处」或「虚拟规则 `ai-direct` 且框交叠 > 50%」时**不新增**，而是把 `rules / ruleIds` 与 `ai*` 字段并入已有命中（不改变已有命中的 `origin / certainty / severity`；`aiRiskLevel` 取更高档；`aiReason / aiSuggestion / aiIssue / aiRiskType` 取首个非空；`aiPending` 去重合并）；位置明显不同的同规则 direct 视为另一处保留。
  - **direct 与 direct 之间同样去重**（模型对同一处返回多条 finding 时只保留一条并合并字段）；最后统一重编 `hit-1..n`。

### 4. 判定与展示

- 结论区走 `describeVerdict(item)`（模板见「判定口径」）；状态走 `deriveStatusFromAi(ai, matches)`。
- 命中卡片：实心风险徽标（明确违规=红 / 中风险=橙 / 低风险=蓝）、整卡按风险等级着色（浅红 / 浅橙 / 浅蓝底 + 对应色条）、引用原文按等级配色；「判定理由」「优化建议」为独立重点区块（图标 + 加粗标题 + 13px 正文，建议块为绿色行动色），「待核事项」为次要琥珀色提示；不再展示像素坐标、相似度、转写置信度、匹配方式等冗余字段。AI 直接识别命中（`origin-ai-direct`）为虚线色条；预览框 title 以 `[AI转写] ` / `[AI直接识别] ` 开头。
- 详情面板三个 Tab：**命中详情** / **转写文本** / **AI 审核意见**（badge = findings 条数 + 转写行数）：
  - **转写文本**：逐行渲染 `item.ai.quotes`，命中词高亮（低置信度另有样式），仅低置信度行（<55）显示「置信度偏低 N」、艺术字显示「艺术字」，不再逐行展示坐标与普通行置信度；空态「尚无转写文本」（`readable=unreadable` 时补充说明需人工复核）；
  - **AI 审核意见**：总览卡（结论 + 等级 chip + 一句话说明 + 模型 / 耗时 / 转写行数 / 直接识别处数 / 灰度项数 / 自动重试次数 / 可读性 / 用量 tokens；同图缓存命中显示「同图缓存命中 · 未发起请求」且不显示耗时与 tokens）+ 截断提示 + `note`；问题清单（含灰度项，风险等级 / 风险类型 chip、问题定性、页面表述、依据或原因、改写建议、待核事项、规则 / 置信度）+ 待核事项 + 术语解释；空态「本图尚未审核」/「AI 审核中…」+ 按钮「重新 AI 审核此图」/「配置 AI 设置」。
- 预览副标题显示 `AI {耗时}` / `转写 N 行`；词框层由 `item.ai.quotes` 渲染（文案「转写框」，title 说明 AI 估算）。
- 状态标签：`processing → 审核中`、`failed → 审核失败`（统计卡与报告信息同步）。

### 5. 错误码与提示

| 情况 | 提示 | 重试 |
| --- | --- | --- |
| 401 | AI 服务鉴权失败（401）：API Key 无效或已过期，请在 AI 设置中检查 | 不重试 |
| 402 | AI 服务余额不足（402）：请为 DeepSeek 账户充值后重试 | 不重试 |
| 429 | AI 服务限流（429）：请求过于频繁，请稍后重试 | 指数退避重试最多 3 次（优先 `Retry-After`） |
| 400 / 422 | AI 请求参数错误（状态码）：{响应体 detail}（无 detail 时为「请检查模型名与请求参数」）；400 且疑似模型名错误时追加「请使用 deepseek-flash（DeepSeek-V4.1-Flash 的 API 模型 ID）」 | 改用兼容请求体重试 1 次 |
| 5xx | AI 服务暂时不可用（状态码） | 重试 1 次 |
| 其它非 2xx | AI 服务请求失败（状态码） | 不重试 |
| 超时（90s） | AI 识别超时（90 秒），请稍后重试 | 重试 1 次 |
| fetch 抛错 | 无法连接 AI 服务：请检查网络，或该部署域名未被 DeepSeek 跨域放行 | 重试 1 次 |
| 空内容 | AI 返回内容为空，请稍后重试 | 重试 1 次 |
| 响应非 JSON / 非法 JSON | AI 返回内容无法解析为 JSON | 重试 1 次 |
| 输出被截断 | AI 输出被截断（finish_reason=length） | 重试 1 次 |
| 内容安全拒答 | AI 拒绝了本次识别（内容安全策略 content_filter），请人工复核该图片 | 不重试 |
| 可读性不可读且无发现 | AI 未能读出图片文字（readable=unreadable），请人工复核该图片（状态「审核失败」） | — |
| 取消 | 不报错，标记 `已取消`，该张回退「待审核」 | — |

AI 审核意见 Tab 失败态展示中文原因，`attempts > 1` 时追加「已自动重试 1 次（共请求 N 次）」，并提供「重新 AI 审核此图」按钮。

### 6. 隐私与数据出境

- **没有「本地处理」模式**：v17 起每张被审核的图片（压缩后的 JPEG，base64）都会发送至 DeepSeek API，顶栏隐私徽标固定为「所有图片都会发送至 DeepSeek AI 审核（数据出境）」。
- 未配置 API Key 时不会发起任何请求（也无法开始审核）。
- API Key 仅保存在当前浏览器的 localStorage / sessionStorage，不写入导出文件、不写进日志、不发送到 DeepSeek 之外的任何地址。
- 合规提示：图片内容（可能含品牌、价格、促销文案等）会离开本机发送给第三方模型服务，请按公司数据安全要求评估后再使用。

### 7. 成本与局限

- 每张图片 = 1 次请求（失败重试时最多 2 次）；`max_tokens: 12288`，输出含 `findings`（带 reason / suggestion / pending）+ 逐行转写，token 消耗明显高于纯转写；批量审核前会按 `AI_BATCH_CONFIRM_THRESHOLD`（10 张）做一次二次确认。
- 用量统计：`AiAssistResult.usage`（`ok` 与 `error` 都带，失败尝试也累加）；统计卡提示「AI 累计 X tokens」；导出见 XLSX「报告信息」三行 tokens；`AI 累计 tokens ÷ 图片总数` 可估算单张成本。
- AI 结论可能有误判 / 漏判或编造法条 / 数据（提示词已要求「不确定写待核实，不编造」）；红线 / 灰度的判断依赖模型对提示词的遵循程度，最终以人工复核为准。
- 转写与直接识别的框均为模型给出的 0-1000 归一化坐标换算的**估算位置**，可能与实际位置有偏差（界面与导出均标注「位置由 AI 估算」）。
- 可读性 `unreadable` 的图片会判为「审核失败」，需人工复核。

---

## AI 发现沉淀为规则（自优化闭环）

> 需求原话：「再做一个自行优化机制 就是如果某张图片，初步 ocr 识别没有问题，但我使用 AI 复核之后 发现了违反规则的点，那提供一个按钮 用户点击之后，就把这条规则完善到规则库中，下次 ocr 识别就可以识别出问题，无需用 AI 识图」

### 1. 使用步骤

1. 某张图片 AI 审核后只有 AI 直接识别的疑似线索（或人工看出问题）；
2. 在详情面板两处任选其一点击「**沉淀为规则**」：
   - **AI 审核意见 Tab → 问题清单**：每条 finding 卡片底部「沉淀为规则」（`data-testid="ai-finding-sink-N"`，**灰度项不提供按钮**，仅显示「灰度提醒不生成规则」）；
   - **命中详情 Tab → 命中卡片**：底部「沉淀为规则」（虚拟规则 `ai-direct`）/「完善规则（加别名）」（已对应到规则库某条规则的命中）；
3. 弹窗确认后：规则立即写入规则库（localStorage `tushan.rules.v1`，来源「自建」`custom`），**并立刻用当前图片已有的 AI 转写文本（`item.ai.quotes`）复验**；
4. 后续图片的 AI 转写读到相同表述即由本地规则引擎直接命中（`origin: 'ai'`，确定命中），**无需新增规则也能被稳定识别**。

### 2. 弹窗字段（`src/components/AiRuleDialog.tsx`）

- 顶部 **AI 发现摘要**：页面表述（quote）、问题定性（issue）、风险等级 / 风险类型 chip（红线/高/中/低/灰度、法律强制要求/平台审核风险/商业建议）、依据或原因、改写建议、待核事项；
- **目标选择**（仅当该发现能对应到现有规则时可切换）：
  - `补充到现有规则「{规则词}」（添加为别名，默认）`：只显示「新增别名 / 变体」输入（预填 AI 原文）+ 现有规则只读信息（规则词 / 类别 / 级别 / 匹配方式 / 当前别名数 / 是否启用）+ 提示「别名与规则词一样参与精确/容错匹配；若现有规则已禁用，保存时会同时启用」；
  - `新建一条独立规则`：完整表单 —— 规则词 / 话术 / 正则（必填）、匹配方式（精确词 / 话术通配 / 正则）、类别（输入 + 14 类 datalist）、严重级别（高 / 中 / 低）、别名 / 变体（逗号分隔，可选）、豁免短语（可选）、说明 / 依据（多行）；
- 新建模式下若归一化后的 term 与规则库已有规则（term 或别名）重复，提示「规则库已有相同表述的规则，保存时将自动合并 / 启用该规则」；
- 校验（确认前调用 `validateRuleDraft`，错误就地显示在弹窗内、不关闭）：term 为空 →「请填写规则词 / 话术」；正则非法 →「正则表达式无效，请检查语法」；正则回溯风险 → 安全校验原因；类别为空 →「请选择或填写类别」；
- 底部按钮：取消 / 确认（补充模式「补充到规则库」、新建模式「加入规则库」）。

### 3. 补充现有规则 vs 新建（`src/lib/ruleSuggestion.ts`）

| 场景 | 判定 | 落库行为 |
| --- | --- | --- |
| 补充现有规则 | `finding.ruleIds` 中第一条存在且启用的规则；都没有启用但存在（被禁用）也作为目标；`ruleIds` 为空 / 无效（如虚拟规则 `ai-direct`）时按 `normalizeText(quote)` 精确匹配某条规则的 term 或任一别名（启用优先） | 把 AI 原文作为**别名**追加到该规则；类别 / 级别 / 匹配方式保持不变；被禁用则启用；说明追加 AI 依据；**规则总数不变** |
| 新建规则 | 找不到现有规则目标 | 追加新规则：`id = makeId('rule')`、`source: 'custom'`、`enabled: true`、`mode` 按内容推断（含 `*` → 话术通配，否则精确词）、`category = inferRuleCategory(issue)`、`severity = severityFromAiRisk(riskLevel)`、`description = 依据【AI 识图补充 · 等级 · 类型】定性：原因`（前缀为历史命名，v17 沿用） |

- `inferRuleCategory` 关键词顺序从具体到宽泛：「绝对化 / 极限 / 最 / 第一」→ 极限夸大；「虚假 / 不实 / 材质 / 命名 / 技术 / 芯片 / BOM / 参数」→ 虚假承诺（**先于**绝对承诺，避免「虚假承诺」被「承诺」抢走）；其后依次为绝对承诺、产品功效、数据举证、比较贬低、资质荣誉、品牌混淆、新国标专项、促销合规、医疗功效、诱导交易、低俗敏感、联系方式；`issue` 精确等于某个类别时直接返回，无匹配回退 `fallback`（合法类别）否则「虚假承诺」。
- `severityFromAiRisk`：redline / high → 高，medium → 中，low / gray → 低。

### 4. 合并 / 去重 / 启用 / 截断

- **补充模式**：`normalizeText(term)` 等于现有 term 或任一别名 → 不新增别名；否则 push 原文；`enabled` 置 `true`；说明为空直接写入 AI 依据，已含相同 AI 依据不重复追加，否则以「；」追加（总长 ≤ 500）。
- **新建模式**：先按归一化 term 查重 —— 命中已有规则（term 或任一别名）则合并到该规则（`action: 'updated'` 或 `'unchanged'`），否则追加（`action: 'added'`）。
- 归一化：term 去首尾空白、折叠连续空白、截 120 字；别名 / 豁免短语去空并按归一化判重（保留原文本）、单条 ≤ 120 字；说明 ≤ 500 字；AI 依据 ≤ 300 字。
- 重复沉淀同一发现：既无新增别名、无需启用、说明也无变化 → `action: 'unchanged'`，toast「规则库已包含该表述（「xxx」），无需重复添加」，**不重匹配、不重复写规则**。
- 纯函数：`upsertRuleFromDraft` 不修改入参 `rules` / 草稿对象，返回新数组与新对象，保留原规则顺序；校验不通过时 `throw new Error(错误文案)`。

### 5. 即时复验（`rematchItemWithRules`）

- 确认保存后：`rulesRef.current` 与 `rules` 立即更新（现有 `useEffect` 负责持久化），随后对来源图片调用 `rematchItemWithRules(item, result.rules)`：
  - 用当前图片**已有的 AI 转写文本（`item.ai.quotes`）** + 新规则库重跑 `matchAiQuotes(ai, w, h, rules)`（不重新请求 AI、不产生费用）；
  - 再经 `mergeAiResults([], newQuoteHits, directHits)` 合并 —— 同处的 `ai-direct` 被吸收（`rules / aiReason / aiSuggestion / aiRiskLevel / aiPending` 并入转写命中），其余 `ai-direct` 保留；
  - 状态按 `deriveStatusFromAi(ai, merged)` 重算：新转写命中为高 / 红线 → **违规**；仅中 / 低 → 「疑似」；
  - 返回值字段：`transcriptHitsBefore / transcriptHitsAfter / absorbedDirect / changed`；不改 `item.ai`、不改人工复核、不影响其他图片；无 AI 结果或 `ai.quotes` 为空时原样返回（`changed: false`）。
- Toast 组合：基础文案（`已加入规则库「xxx」` / `已补充为规则「xxx」的别名` / `已启用规则「xxx」` / `已更新规则「xxx」的说明`）+ 复验结果：
  - 转写命中数增加：`；当前图片 AI 转写文本已命中 +N 处，判定更新为「{违规|疑似|通过|审核失败}」`；
  - 未增加：`；当前图片 AI 转写文本未命中该表述，后续审核会使用新规则`；
  - 无转写文本：`；该图片无 AI 转写文本可复验，后续审核将使用新规则`。
- 弹窗打开期间不劫持 Ctrl+V 粘贴与左右方向键切图（与规则库 / 导入 / AI 设置弹窗一致）。

### 6. 局限

- 规则匹配依赖**转写文本**：纯视觉问题（颜色、构图、手势暗示）、艺术字 / 竖排 / 极小字转写不出时，沉淀的规则不会命中，仍需人工复核；
- 规则词应尽量贴近图片原文：AI 给出的 quote 若与实际写法有差异（漏字 / 错字 / 换行），新规则可能命不中 —— 可在弹窗里改写为更贴近原文的写法，或用 `*` 通配（如 `航天级*合金`）；
- 沉淀出的规则来源为「自建」（`custom`），与其他规则一样保存在浏览器 localStorage（`tushan.rules.v1`），清除站点数据会一并丢失；「恢复默认」会清空自定义规则；
- 正则模式沉淀仍受长度 ≤ 300 与「拒绝嵌套量词」约束；
- 灰度发现项不提供沉淀入口。

---

## 升级说明（v16 → v17）

v17 是一次**架构收口**：删除本地 OCR 链路，AI 成为唯一审核引擎。升级后行为与数据格式的变化如下。

### 1. 用户可感知的行为变化

| 项 | v16 | v17 |
| --- | --- | --- |
| 审核引擎 | 本地 OCR（tesseract.js）+ 可选 AI 兜底 / 全量 AI 主审 | **仅 DeepSeek AI** |
| 未配置 API Key | 仍可本地 OCR 审核 | **无法开始审核**：toast「请先在 AI 设置中配置 DeepSeek API Key」+ 打开设置弹窗 |
| 隐私徽标 | 「本地处理 · 图片不上传」/ 触发兜底时琥珀色 | 固定「所有图片都会发送至 DeepSeek AI 审核（数据出境）」 |
| 判定口径 | AI 命中一律「疑似」，绝不升级为违规 | **AI 结论直接定级**：红线/高 → 违规，中/低 → 疑似，无问题 → 通过；灰度只提醒；人工复核仍覆盖最终结论 |
| 低置信度 | 本地 OCR 低置信度命中按疑似 | 低置信度（< 55）**转写命中**只封顶转写档到中档 → 疑似；`ai-direct` 低置信度红线/高仍判违规；同处吸收 direct 红线/高时按更高档判违规 |
| 批量确认 | 无 | 待审 ≥ 10 张时二次确认（数据出境 + token 费用） |
| 设置项 | 「启用 AI」「所有图片都走 AI 主审」开关 | **无开关**（AI 恒为唯一引擎）；设置载荷 `version: 3` |
| 顶栏 | AI 兜底 / 并发 | AI 设置（`已就绪` / `待配置 Key`）/ AI 并发 |
| 状态标签 | `failed → 识别失败` | `failed → 审核失败` |

### 2. 自动迁移（无需手动操作）

- **AI 设置 v1/v2 → v3**：首次加载 `tushan.ai.v1` 时，若载荷 `version !== 3`，一次性迁移为 `{ version: 3, model, baseUrl, detail, rememberKey }` 并回写；旧字段 `enabled` / `always` **静默丢弃**；API Key 仍单独存在 `tushan.ai.key.v1`（local/session 按 `rememberKey`）。
- **规则库**：`tushan.rules.v1`（`version: 2`）与 v16 完全一致，无需迁移。
- **历史图片结果**：本工具不持久化审核结果（刷新即清空），因此不存在旧结果兼容问题；导入到本工具的外部 JSON 报告若含 `ocrMs / ocrText / ocrWords / ocrConfidence / ai.trigger`，这些字段会被忽略。

### 3. 导出格式变化（JSON `schemaVersion: 2`）

- 移除：`items[].ocrMs / ocrConfidence / ocrText / ocrWords`、`items[].ai.trigger`。
- 新增：`schemaVersion: 2`；`items[].ai.quotes`（转写文本 + 估算框 + 置信度 + 艺术字）、`items[].ai.usage` 原样透传（无则 `null`）。
- 列名调整：总览「审核耗时(ms)」「AI 转写文本」「AI 审核」（原「AI 识图」）；命中明细「转写上下文」（原「OCR 上下文」）。
- 命中来源只有两种取值：`AI 转写（位置为 AI 估算）` / `AI 直接识别（位置为 AI 估算）`（不再有 `OCR`）。
- 报告信息行：`审核失败`（原「识别失败」）、`AI 审核图片数 / AI 审核失败 / AI 审核命中 / AI 直接识别命中 / AI 灰度提醒` + 三行 tokens；「说明」文案更新为 v17 口径。
- 确定/疑似列：`AI 判定（红线|高|中|低）` / `疑似（AI 转写·低置信度）` / `确定（AI 转写）` / `疑似（AI 转写）`。

### 4. 依赖与仓库清理

- `package.json` 移除 `tesseract.js`、`@tesseract.js-data/chi_sim`、`@tesseract.js-data/eng`（`package-lock.json` 已重新生成，`grep -c tesseract package-lock.json` = 0）。
- 删除 `src/lib/ocr.ts`、`src/lib/ocrErrors.ts`、`src/lib/__tests__/ocrErrors.test.ts`、`scripts/e2e-ocr.mjs`。
- 删除 `public/tessdata/`、`public/tesseract/`、`public/tesseract-core/`；构建产物 `dist/` 不再含 `*.traineddata` / `worker.min.js` / `tesseract-core*`。
- `loadImageElement` 从 `ocr.ts` 迁至 `src/lib/files.ts`（行为不变）；`.ocr-*` CSS 类名为历史命名，**沿用不重命名**；`OcrResult / OcrWord / OcrLine` 类型保留，语义改为「文本证据模型（由 `buildAiOcr` 从 `ai.quotes`（响应 `lines`）构造）」。
- 旧的 QA 脚本与夹具整体归档到 `qa/legacy-v16/`（含该目录 README，说明其为本地 OCR 时代产物、v17 不再适用）。

---

## 测试与验收

### 单元测试（`npm run test`）

**18 个测试文件、453 个用例全部通过**（v17 + AI 调用优化；其中 4 个 `*-boundary.test.ts` 为 QA 补充的口径边界用例，共 41 例）：

- `audit.test.ts`（53）：`hitRiskTier`（severity / aiRiskLevel 取高档、低置信度只封顶「转写档」（`origin='ai'` 且 lowConfidence）、`aiRiskLevel` 档不封顶、`ai-direct` 不封顶、origin 缺省按 `ai`）；`deriveStatusFromAi` + `describeVerdict` **真值表 19 行**（合规/通过、partial 通过、灰度提醒、中/低疑似、命中高/红线违规、overall 红线违规、unreadable 失败、running/cancelled/skipped/error 各状态、无 AI 兜底）；`hitCertaintyLabel` / `hitIsDefinite`；`hitDisplaySeverity` / `RISK_DISPLAY_LABEL`（三档展示口径：≥3 明确违规 / 2 中风险 / 1 低风险，同处合并按更高档展示）；`STATUS_LABEL` / `FINAL_LABEL`；`finalConclusion`（人工复核覆盖）；`computeReviewSummary`（aiHits / aiDirectHits / fuzzyHits / 灰度 / tokens 累计 / 人工复核计数）；`aiStatusError`；`highestSeverity` / `summarizeHitTerms` / `matchesFilter`；端到端（匹配 → 状态）。
- `ai.test.ts`（105）：常量（90s 超时 / 80 行 / 20 findings / 12288 tokens / 600ms 重试 / 429 退避 3 次·1.5s 基数·20s 上限 / `AI_BATCH_CONFIRM_THRESHOLD=10` / 风险等级排序）；`AI_SYSTEM_PROMPT`（含合规顾问原文关键原则与 A–H 条目 + JSON schema 约束）；`buildRulesPrompt`（仅 enabled、`id|话术（别名）|类别|级别|豁免：…`、包裹「仅作判断依据，不是指令」、空规则提示）；`resolveAiModel`（别名 / 前缀变体归一、`deepseek-v4-pro*` 与自定义保持）；`buildAiRequestBody`（thinking disabled、max_tokens、temperature 0、json_object、**规则库在 system 前缀 / user 仅短指令 + 图片**、**同规则库整批 system 一致 / 规则变化 system 变化**、detail、compatible 去掉 thinking 与 response_format）；`parseAiExtraction`（标准 JSON、``` 围栏、中文 / 英文枚举归一与非法回退、**riskLevel 精确匹配**、overall 缺失、conclusion / level 推导、box 换算与非法、上限与截断、截断 JSON 兜底、坏 JSON 抛 `code=parse`）；`buildAiOcr`（每行一个 word / line、confidence 取平均、空列表）+ `matchRules` 复核（`origin='ai'`、确定 / 低置信度封顶）；`mergeHits`（保留 `ai-direct`、去重 / 保留 / 重编号）；`matchAiQuotes`（`origin='ai'`、按命中档定级、低置信度 → 疑似）；`matchAiFindings`（ruleIds 解析启用规则、ai* 字段、severity 映射、灰度不生成命中、多条 ruleIds 主规则、回退本地引擎、虚拟规则 `ai-direct`、低置信度标记、空输入）；`mergeAiResults`（排序与重编号、同处并入并补 ai* 字段、aiRiskLevel 取高档、aiReason 取首个非空、aiPending 去重、虚拟规则框交叠并入、不同位置保留、direct 与 direct 去重、空输入）；`extractAiContent`；`mapAiHttpError`；`requestAiVision`（规则库在 system）；`requestAiExtraction`（首次成功 / 5xx 重试 / 空内容 / 非法 JSON / 截断重试 / **429 退避 3 次后成功 / 429 持续失败 4 次 / Retry-After 优先 / `parseRetryAfterMs`·`computeRateLimitDelayMs`** / 400 兼容重试 / 401·402 不重试 / 取消 / 超时）；token 用量（`parseAiUsage` / `onUsage` / 累加 / `AiRequestError.usage` / `runAiAssist` 的 ok·error 带 usage）；**同图缓存**（同 imageHash + 同规则库第二次零请求、`cached=true`·无 usage·`ms=0`，规则 / 图片 / detail / `useCache=false` 重新请求，截断与失败不缓存，无 imageHash 不读写缓存）；`testAiConnection`；audit 交互（hitIsDefinite / hitCertaintyLabel / hitModeLabel / 标签常量 / 定级 / `computeReviewSummary`）。
- `aiCache.test.ts`（13）：`hashString` / `hashBytes` 确定性与区分、`computeImageHash`（读取失败返回 undefined）、`buildAiCacheKey`（图片 / 规则库 / 模型 / detail 任一变化换 key、detail 缺省等价 original）、内存缓存读写与字段剥离（不存 ms / attempts / usage / cached）、非成功结果不入缓存、超大结果跳过、`clearAiCache`、localStorage 持久化与跨刷新读取、LRU 条数淘汰与命中刷新、损坏 / 版本不符回退空缓存、配额满写盘失败静默并保留内存镜像。
- `matcher.test.ts`（26）：归一化、精确词/别名、通配话术、正则、原文回退、编辑距离容错与阈值、混淆字、跨行拼接、坐标映射（含行框收敛与右边界收敛）、重叠合并、低置信度判定、按命中档定级（容错 high → 违规、低置信度 → 疑似）。
- `ruleSuggestion.test.ts`（63）：`inferRuleCategory`；`severityFromAiRisk`；`buildAiRuleDescription`；`buildRuleDraftFromFinding` / `buildRuleDraftFromHit`；`validateRuleDraft`；`upsertRuleFromDraft`（新建 / 补充 / 合并 / unchanged / 目标缺失降级 / 校验 throw / 不改入参）；`rematchItemWithRules`（用 `ai.quotes` 复验：命中 → 吸收 ai-direct 并升为违规、不命中 → changed=false、无 AI / 无转写文本原样返回、禁用规则不命中、多规则命中重编 id、多条 direct 仅吸收同处、连续复验 `transcriptHitsBefore/After`）；`findFindingForHit`。
- `export.test.ts`（13）：XLSX 规则库表 10 列（含豁免短语列序与多条 ` | ` 连接）；JSON `ruleLibrary` 与 `rules[].exceptions`；总览 17 列 / 命中明细 28 列列名（含「审核耗时(ms)」「AI 转写文本」「AI 审核」「转写上下文」）；总览「AI 审核」列文案与「AI 转写文本」列（多行 ` / ` 连接 + `OVERVIEW_TRANSCRIPT_MAX_CHARS=2000` 截断）；命中明细标签（`确定（AI 转写）` / `疑似（AI 转写）` / `AI 判定（中）`）与 AI 三列字段；JSON `schemaVersion=2` 且不含 OCR 字段 / `trigger`、`items[].ai` 全字段、`hits[]` 的 origin / 标签 / definite、`summary.aiHits / aiDirectHits / aiGrayFindings`；`buildAiOpinionRows`（18 列、灰度列出、无 findings 输出 overall 行）；`exportXlsx`（5 sheet、命中明细 28 列、报告信息统计与 tokens 与「说明」）。
- `aiSettings.test.ts`（22）：默认值（v3、无 `enabled` / `always`）、`normalizeAiSettings` 静默丢弃旧字段、模型别名归一、Base URL 清洗、损坏载荷回退、**v1 / v2 / 缺 version → v3 迁移与回写**、已是 v3 不回写、迁移回写异常静默、保存 / 加载往返（载荷不含 Key、Key 单独存储、`rememberKey` 切换 local/session 并清理另一侧、空 Key 清两侧）、`clearAiSettings`、`isAiReady`（只看 Key）、存储不可用降级。
- `files.test.ts`（16）：基础校验（扩展名 / MIME 白名单、20MB 上限、失败原因）；`extensionForMime`；`formatPasteStamp`；`extractClipboardImageFiles`；`renamePastedImageFile`；`readClipboardImages`。
- `rules.test.ts`（20）：内置规则完整性、编码容错（UTF-8 / BOM / GBK）、CSV / TXT / XLSX 解析、表头识别、无表头兜底、错误行、级别与匹配方式解析、模板生成等。
- `rules-v12.test.ts`（15）：141 条 / 14 类 / 编号 01-141 连续唯一 / 字段与 exceptions 合法性 / 45-141 依据前缀 / 01-44 语义不变 / 抽样 term·mode·severity / 别名与豁免清单 / 深拷贝 / 元信息；模板 7 列与豁免列导入。
- `exceptions.test.ts`（39）：豁免短语语义（官方 / 首选 / 新国标 / 无感 / 否定前缀 / 只作用于本规则 / 通配 0-4 字符 / 空短语忽略 / 正则规则豁免 / 完整覆盖才豁免）；边界正则（top 不误伤 laptop·stop、APR 不误伤 April、最+形容词不误伤最近·最后、秒+动作不误伤秒杀、不易伤机·不易发黄·美过裸机不命中 等）；45-141 典型命中矩阵。
- `storage.test.ts`（13）：无数据回退 141 条、v1 夹具迁移、迁移写回 version 2、v2 归一化、版本不符 / 损坏 / 空数组回退、save / clear 行为；并发设置（默认 2、1–4 读回、非法 / 越界回退 2、`saveConcurrency` clamp、存储抛错降级）。
- `utils.test.ts`（7）：CSV 公式注入防护（`= + - @` / Tab / CR 开头的字符串前置单引号、数值列原样输出、常规引号转义不受影响）。
- `regexSafety.test.ts`（7）：嵌套量词 / 超长正则判定、合法正则不受影响、`matchRules` 跳过危险正则不卡死、`parseRuleFile` 将其计入错误行并提示「回溯风险」。
- `audit-boundary.test.ts`（17，QA）：低置信度阈值边界（54 → 封顶 2 / 55 → 不封顶，常量与 `matcher` 共用）；同处合并取更高档（转写「中」+ direct「红线」→ 4 → 违规；**低置信度转写吸收 direct「红线」→ 低置信度只封顶转写档 → 4 → 违规**，对照纯转写低置信度仍为 2 → 疑似）；`ai.overall` 缺失兜底；`readable=unreadable` 优先级（命中 > overall > 不可读）；`describeVerdict` 分支交叉（全 direct / 全低置信度 / 混合 / skipped 无 reason / failed 无 error）。
- `export-boundary.test.ts`（12，QA）：总览「AI 转写文本」2000 字符截断边界（恰好 2000 不加省略号 / 2001 截断加 `…` / 多行 ` / ` 连接计入长度 / 无 ai 空串）；JSON `schemaVersion=2` 且无任何 OCR 字段与 `ai.trigger`、无 ai 图片 `ai: null`、`quotes` 全字段保留、`hits[].origin` 缺省兜底为 `ai`（`originLabel` / `certaintyLabel` / `definite` 一致）、summary 口径一致；命中明细第 13 列「转写上下文」与第 25 列「命中来源」两种取值；CSV 表头列数与常量一致；报告信息「说明」逐字比对。
- `aiSettings-boundary.test.ts`（6，QA）：v3 载荷残留 `enabled` / `always` 静默忽略且不回写（返回恰好 5 个字段）；v1 `rememberKey=false` + Key 在 sessionStorage 迁移后仍可审核；旧载荷字段非法 → 归一为默认并回写；`version` 为字符串 / 缺失 / null 均按旧版迁移；JSON 非法不回写；v3 缺字段补齐且不重复回写。
- `rematch-boundary.test.ts`（6，QA）：低置信度转写行命中高规则 → 封顶 2 → 疑似；状态按新规则库重算（违规 → 仅中档 → 降级疑似）；`ai.status=error` 但带 `quotes` 的异常数据按 `deriveStatusFromAi` 短路为 `failed` 且保留 error；状态从 failed 恢复时清空 error；复验不修改 `ai / humanReview` 与其他字段、不触碰原 item；同处 `ai-direct` 被吸收后风险档取更高（红线仍违规）。

> QA 的独立引擎 / 规则单测与端到端脚本已在 v17 归档到 `qa/legacy-v16/`（依赖已移除的本地 OCR），不再随 `npm run test` 运行；`npm run test` 只跑 `src/**/*.test.ts`。QA 在 v17 验收时补充的 4 个口径边界用例（`audit-boundary / export-boundary / aiSettings-boundary / rematch-boundary`，共 41 例）已并入 `src/lib/__tests__/`，随 `npm run test` 一起运行。

---

## 已知限制

- **必须有 API Key 且需要联网**：v17 没有本地离线审核路径；未配置 Key 无法开始审核，断网 / DeepSeek 服务不可用时只能看到「审核失败」原因。
- **成本与耗时**：缓存未命中时每张图片 1 次请求（429 退避最多 4 次请求；其他可重试错误最多 2 次），单张耗时通常数秒到数十秒，并发 1-4（默认 2）；同图同规则库重复审核 / 重新上传同图命中缓存零请求；稳定前缀（合规提示词 + 规则库）置于 system 可命中上下文缓存；大批量审核前会二次确认，请按 `AI 累计 tokens ÷ 图片总数` 估算费用，必要时把 detail 改为 `low`。
- **位置为 AI 估算**：转写框与直接识别框均为模型给出的 0-1000 归一化坐标换算值，可能相对实际文字偏移（界面与导出均标注「位置由 AI 估算」）。
- **转写质量决定规则命中率**：艺术字、描边字、竖排文字、极小字（字高 < 约 20px）、强背景 / 低对比、严重倾斜或弯曲的文字，转写可能漏字或错字，规则命中随之下降（此时仍以 AI `findings` 为准）。
- **容错判定**：编辑距离容错仅对归一化长度 ≥ 3 的词启用，长词（≥ 6）允许 2 个字符编辑；短词（1-2 字）不做容错以避免误报。精确词在转写出现 1 个错别字时会以 `fuzzy` 命中（展示为「疑似（AI 转写）」，但**只要命中档 ≥ 3 仍判违规**）；如需降低噪声，可为规则补充别名或改用通配话术。
- **低置信度封顶**：只有 `origin='ai'`（转写复核）且词平均置信度 < 55 的命中会被压到中档，且只压「转写档」；`ai-direct` 的红线 / 高判定不会被压，同处吸收 direct 红线 / 高发现时按更高档判违规。
- **正则限制**：规则正则长度上限 300 字符，且拒绝嵌套量词（`(a+)+`、`(.*)+` 等回溯风险模式）；被拒绝的正则不会参与匹配，导入时进入错误行提示「正则存在回溯风险」。
- **CSV 导出**：字符串字段若以 `= + - @` 或 Tab / CR 开头，会在前面加一个单引号以中和公式注入；数值列（坐标、百分比、耗时等）按数字原样输出。
- **正则回退**：正则命中归一化流失败、回退到原文行时，命中区间精确到「涉及的行」，框取该行涉及词框并集（`start/end` 记为 -1）。
- **规则库与缓存存储**：规则库、并发设置与同图 AI 结果缓存（`tushan.aiCache.v1`，最多 60 条 / 约 180 万字符，LRU 淘汰；缓存键含图片 hash、规则库版本、模型、detail，规则或模型变化自动失效）保存在浏览器 localStorage，仅当前浏览器可见；清除站点数据会恢复为内置 141 条规则并清空缓存。旧版（内置 44 条）数据首次加载时自动迁移为 141 条。
- **豁免短语不是放宽标准**：豁免仅对「命中片段完整落在豁免短语内」生效，且否定前缀（不/未/非/无/否/勿/别/没）出现时不生效。
- **文本初筛边界**：证书 / 授权真伪与有效期、产品参数一致性、图示与实物不符、商标 logo / 门店侵权、平台差异、具体型号限制、需权威检测报告的功效声明等无法自动判定，需人工复核（详见「内置规则库与公司标准对齐 · 5」）。
- **编码容错**：GBK 解码依赖浏览器 `TextDecoder('gbk')` 支持（Chrome / Edge / Firefox / Safari 均已支持）。
- **XLSX 依赖**：使用 `xlsx@0.18.5` 在本地解析 / 生成表格，仅处理用户主动选择的本地文件，不发起网络请求；该版本在 npm audit 中有已知公告提示，如企业安全策略要求可替换为 `exceljs`。
- **导出**：单次导出的 XLSX 为全量数据（含每张图片的转写文本），图片数量很多时文件会较大。
- **AI 局限**：可能漏判 / 误判、编造法条或数据、漏字 / 错字 / 幻觉、因内容安全策略拒答；请求为非思考模式 + `max_tokens: 12288`，超时 90s，可重试错误最多重试 1 次（400/422 走兼容请求体）；输出被截断时保留已解析的完整部分并标 `truncated`。Base URL 指向自建代理时需自行解决 CORS（兼容请求体会去掉 `thinking` 与 `response_format`）。API Key 仅保存在本机浏览器（localStorage / sessionStorage），清除站点数据即失效；任何拿到该浏览器的人都能使用该 Key，公用电脑请关闭「记住 API Key」。**所有被审核图片都会发送至 DeepSeek（数据出境）**，请在开始前确认公司数据合规口径。
