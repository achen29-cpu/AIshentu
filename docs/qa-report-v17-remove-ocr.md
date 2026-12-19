# v17 改造 QA 验证报告 · 彻底移除本地 OCR，AI 成为唯一审核引擎

| 项 | 内容 |
| --- | --- |
| 项目 | 图审哨兵 · 电商上新图审台（`C:/Users/Administrator/Desktop/图审工具`） |
| 验证对象 | v17 改造（T01–T12）：移除 tesseract / 本地 OCR，AI 为唯一审核引擎，状态推导单一入口 |
| 验证人 | QA 工程师 严过关（software-qa-engineer） |
| 验证日期 | 2026-12-19 |
| 基线文档 | `docs/prd-v17-remove-ocr.md`（515 行）、`docs/arch-v17-remove-ocr.md`（1252 行） |
| 最终判定 | **通过**（无 P0 / P1 源码缺陷；P2 观察项 5 条、文档偏差 5 条，见 §7 / §8） |
| 路由判定 | **NoOne**（源码无需返工；QA 新增测试自身的 2 处断言问题已由 QA 自行修复） |

---

## 0. 结论摘要

1. **基础验证通过**：工程师交付的 13 个测试文件 384 个用例全过（实测 1.30s）；QA 新增 4 个边界测试文件 41 例后为 **17 文件 425 例全过**（1.44s）；`npm run build` 通过（`tsc -b && vite build`，2485 modules，3.54s，dist 985 KB）。
2. **产物干净**：`dist/` 仅 4 个文件（`index.html`、`assets/index-*.css`、`assets/index-*.js`、`favicon.svg`），无 `tesseract*` / `*.traineddata*` / `worker.min.js`；`public/` 仅剩 `favicon.svg`。
3. **PRD/架构逐项对照**：判定单一入口（`hitRiskTier` / `deriveStatusFromAi` / `describeVerdict`）、真值表 19 行、verdict 模板 14 行、`AiSettings` v3 迁移、`rematchItemWithRules`、`ensureAiReady` 三处前置、批量二次确认、取消语义、导出 17/28 列与 `schemaVersion: 2`、XLSX 5 sheet、组件文案与残留清理 **全部符合**。
4. **端到端冒烟**：`vite preview` + 无头 Edge + `playwright-core` 路由拦截 `**/chat/completions`，**61 项检查全部通过**（0 console error / pageerror）。
5. **源码缺陷**：P0 = 无，P1 = 无；P2 观察 5 条（注释口径、提示词旧措辞、历史 `origin` 与 `definite` 导出字段不一致、低置信度封顶与 direct 红线的交叉边界待产品确认）。
6. **文档偏差**：README 响应示例字段写 `quotes`（实际协议/解析器为 `lines`）等 5 条，均不阻塞验收。

---

## 1. 验证环境

| 项 | 实测值 |
| --- | --- |
| OS | Windows（Git Bash / PowerShell 可用） |
| Node / npm | v22.23.4 / 10.9.9 |
| vitest | 2.1.9（`vite.config.ts` 仅跑 `src/**/*.test.ts`，node 环境） |
| vite | 5.4.21，base `./` |
| TypeScript | 5.6.x（`tsc -b`） |
| 无头浏览器 | Microsoft Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）+ `playwright-core` 1.66 |
| 预览服务 | `npm run preview` → `http://127.0.0.1:4173/`（验证结束已停止，端口已确认关闭） |
| 代码状态 | 工程师 T01–T12 交付态；QA **未修改任何源码**、未 `git commit/push`、未改 PRD/架构文档 |

---

## 2. 执行命令与实测输出

### 2.1 单元测试（工程师交付态，QA 新增测试之前）

```text
$ npm run test
 Test Files  13 passed (13)
      Tests  384 passed (384)
   Duration  1.30s
```

与工程师自报、README L24 / L515「13 个测试文件、384 个用例」**一致**。

### 2.2 单元测试（加入 QA 新增边界测试后 · 最终态）

```text
$ npm run test
 ✓ src/lib/__tests__/files.test.ts (16 tests)
 ✓ src/lib/__tests__/aiSettings-boundary.test.ts (6 tests)
 ✓ src/lib/__tests__/aiSettings.test.ts (22 tests)
 ✓ src/lib/__tests__/rules.test.ts (20 tests)
 ✓ src/lib/__tests__/rules-v12.test.ts (15 tests)
 ✓ src/lib/__tests__/export-boundary.test.ts (12 tests)
 ✓ src/lib/__tests__/audit-boundary.test.ts (17 tests)
 ✓ src/lib/__tests__/matcher.test.ts (26 tests)
 ✓ src/lib/__tests__/rematch-boundary.test.ts (6 tests)
 ✓ src/lib/__tests__/export.test.ts (13 tests)
 ✓ src/lib/__tests__/ruleSuggestion.test.ts (63 tests)
 ✓ src/lib/__tests__/storage.test.ts (9 tests)
 ✓ src/lib/__tests__/audit.test.ts (49 tests)
 ✓ src/lib/__tests__/exceptions.test.ts (39 tests)
 ✓ src/lib/__tests__/utils.test.ts (7 tests)
 ✓ src/lib/__tests__/ai.test.ts (98 tests)
 ✓ src/lib/__tests__/regexSafety.test.ts (7 tests)

 Test Files  17 passed (17)
      Tests  425 passed (425)
   Duration  1.44s
```

### 2.3 构建

```text
$ rm -rf dist && npm run build
> tsc -b && vite build
vite v5.4.21 building for production...
✓ 2485 modules transformed.
dist/index.html                   0.65 kB │ gzip:   0.52 kB
dist/assets/index-Et2CVUKQ.css   48.75 kB │ gzip:   9.34 kB
dist/assets/index-D4mNDzpt.js   920.92 kB │ gzip: 312.94 kB
✓ built in 3.54s
```

`dist/` 文件清单（`find dist -type f`）：

```text
dist/assets/index-D4mNDzpt.js
dist/assets/index-Et2CVUKQ.css
dist/favicon.svg
dist/index.html
```

- 体积：`du -sh dist` → **985K**
- 残留扫描：`find dist -iname "*tesseract*" -o -iname "*.traineddata*" -o -iname "worker.min.js"` → **0 命中**

### 2.4 端到端冒烟

见 §6（61/61 PASS）。脚本为 QA 临时文件（`.qa-smoke-v17.mjs`），跑完已删除，不进交付物。

---

## 3. 判定单一入口逐项对照（`src/lib/audit.ts`）

| # | 架构/PRD 要求 | 结论 | 证据（文件:行号） |
| --- | --- | --- | --- |
| 3.1 | `hitRiskTier = max(tier(severity), tier(aiRiskLevel))`，`SEVERITY_TIER = {high:3, medium:2, low:1}`，`AI_RISK_TIER = {redline:4, high:3, medium:2, low:1, gray:0}` | 符合 | `src/lib/audit.ts:132-133`、`145-155` |
| 3.2 | 低置信度（`lowConfidence`）封顶 2 档，仅作用于 `origin==='ai'`；`origin` 缺省视为 `ai`；`ai-direct` 不封顶 | 符合 | `src/lib/audit.ts:150-153`（`const origin = hit.origin ?? 'ai'; if (origin === 'ai' && hit.lowConfidence && tier > 2) return 2`） |
| 3.3 | `RISK_TIER_VIOLATION = 3`、`RISK_TIER_SUSPECTED_MIN = 1`、`RISK_TIER_LOW_CONFIDENCE_CAP = 2` | 符合 | `src/lib/audit.ts:124-128` |
| 3.4 | `deriveStatusFromAi` 短路顺序：running→processing / cancelled\|skipped→pending / error→failed → maxTier≥3→violation → overall redline\|level∈{redline,high}→violation → maxTier≥1→suspected → overall risky\|level∈{medium,low}→suspected → ok&&unreadable→failed → passed | 符合（顺序与 arch §3.1 完全一致） | `src/lib/audit.ts:181-200` |
| 3.5 | `AI_UNREADABLE_MESSAGE` 逐字 | 符合 | `src/lib/audit.ts:168` = `'AI 未能读出图片文字（readable=unreadable），请人工复核该图片'` |
| 3.6 | `aiStatusError(ai, status)`：非 failed → undefined；`ai.status==='ok'`（不可读）→ `AI_UNREADABLE_MESSAGE`；否则 `ai.error ?? undefined` | 符合 | `src/lib/audit.ts:203-207` |
| 3.7 | `STATUS_LABEL.processing='审核中'`、`failed='审核失败'`，其余枚举不变；`FINAL_LABEL` 对应「违规 / 通过 / 待审核 / 审核失败」 | 符合 | `src/lib/audit.ts:31-38`、`49-56` |
| 3.8 | `hitCertaintyLabel` 四类取值 + `ai-direct` 按 `AI_RISK_LEVEL_LABEL` 拼「AI 判定（红线\|高\|中\|低）」；`ai-direct` 无 `aiRiskLevel` 兜底「AI 判定」 | 符合 | `src/lib/audit.ts:100-112` |
| 3.9 | `hitIsDefinite` 语义收窄为展示/导出字段：`origin==='ai' && certainty==='exact' && !lowConfidence`，状态推导不再调用 | 符合（严格比较：`origin` 缺省为 false） | `src/lib/audit.ts:89-97`；`deriveStatusFromAi` 内无 `hitIsDefinite` 调用 |
| 3.10 | `computeReviewSummary`：`aiHits` 计全部命中、`aiDirectHits` 仅 `ai-direct`、`fuzzyHits = !hitIsDefinite`、tokens 统计不依赖 `ai.status` | 符合 | `src/lib/audit.ts:312-360`（含 `aiTotalTokens` 累加不判 status） |
| 3.11 | `finalConclusion`：failed / pending / processing 直出；`humanReview` 优先于机器状态 | 符合 | `src/lib/audit.ts:262-268` |

### 3.1 真值表 19 行（PRD §7.4）逐行核对

> 「单测覆盖」列 = `src/lib/__tests__/audit.test.ts` 是否已有对应用例（`describe('deriveStatusFromAi + describeVerdict：真值表 19 行')`，`audit.test.ts:202-362`）。

| # | 场景 | 实现结论 | 实现证据 | 单测覆盖 |
| --- | --- | --- | --- | --- |
| 1 | ok / 合规 / 0 发现 / 0 命中 → 通过，`AI 审核通过：未发现违规风险（转写 N 行）` | 符合 | `audit.ts:199`、`237` | ✅ `audit.test.ts:203` |
| 2 | 合规 + 转写命中（中/低）→ 疑似，`N 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核` | 符合 | `audit.ts:194`、`256` | ✅ `audit.test.ts:212` |
| 3 | 合规 + 转写命中（高）→ 违规，`N 处命中 · 最高风险「高」（AI 转写经规则库复核）` | 符合 | `audit.ts:190`、`245-246` | ✅ `audit.test.ts:221` |
| 4 | 仅低置信度命中 → 疑似，`N 处疑似命中（AI 转写·低置信度），建议人工复核` | 符合 | `audit.ts:151-152`、`251-253` | ✅ `audit.test.ts:230` |
| 5 | 灰度 k 项、无其他 → 通过，`AI 审核通过（另有 k 项灰度提醒，可保留需补备注）` | 符合 | `audit.ts:232`、`236` | ✅ `audit.test.ts:239` |
| 6 | overall 中/低 + ≥1 finding → 疑似，`AI 判定有风险（中/低）：N 处命中，建议人工复核` | 符合 | `audit.ts:195-196`、`255` | ✅ `audit.test.ts:248` |
| 7 | overall 中/低 + 未定位（0 命中）→ 疑似，`AI 判定有风险（中/低），未定位到具体表述，请人工复核` | 符合 | `audit.ts:195-196`、`250` | ✅ `audit.test.ts:257` |
| 8 | 红线必改 + ≥1 finding → 违规，`AI 判定红线必改（红线/高）：N 处命中 · 规则命中 X 处 / AI 直接识别 Y 处` | 符合 | `audit.ts:191-192`、`242-243` | ✅ `audit.test.ts:265` |
| 9 | 红线必改 + 未定位 → 违规，`AI 判定红线必改（未定位到具体表述），请人工复核` | 符合 | `audit.ts:191-192`、`241` | ✅ `audit.test.ts:274` |
| 10 | overall 与命中同时满足 → 取更严重一档 | 符合（先判 maxTier≥3，再判 overall） | `audit.ts:190-197` | ✅ `audit.test.ts:282` |
| 11 | 合规 + 0 命中 + `readable=unreadable` → 审核失败 + `AI 未能读出图片文字（readable=unreadable），请人工复核该图片` | 符合 | `audit.ts:198`、`168`、`203-206` | ✅ `audit.test.ts:289` |
| 12 | 合规 + `readable=partial` → 通过，`AI 审核通过（部分文字可读，未发现风险）` | 符合 | `audit.ts:199`、`235` | ✅ `audit.test.ts:297` |
| 13 | `ai.status=error` → 审核失败，`item.error ?? 'AI 审核失败'`（中文原因） | 符合 | `audit.ts:186`、`228` | ✅ `audit.test.ts:305` |
| 14 | `cancelled` → 待审核，`已取消，未完成审核` | 符合 | `audit.ts:185`、`223` | ✅ `audit.test.ts:314` |
| 15 | `skipped`（历史兼容）→ 待审核，`未执行：未配置 API Key` | 符合（实现为 `未执行：${ai.reason ?? '未配置 API Key'}`） | `audit.ts:185`、`224` | ✅ `audit.test.ts:320` |
| 16 | `running` → 审核中，`AI 审核中…` | 符合 | `audit.ts:184`、`227` | ✅ `audit.test.ts:326` |
| 17 | 无 ai（文件校验/解码失败）→ 审核失败，不发起请求 | 符合（入队即置 failed，不进入状态推导） | `audit.ts:228`；`App.tsx` 入队校验分支 | ✅ `audit.test.ts:332` |
| 18 | 人工复核 `confirmed` → 机器状态不变，最终结论=违规 | 符合 | `audit.ts:265` | ✅ `audit.test.ts:340` |
| 19 | 人工复核 `false_positive` → 机器状态不变，最终结论=通过 | 符合 | `audit.ts:266` | ✅ `audit.test.ts:347` |

**结论：19 行真值表逐行符合，且 `audit.test.ts` 对 19 行各有 1 个专属用例（非合并断言）。**

### 3.2 verdict 模板 14 行（arch §6.4）逐字核对

| 场景 | arch 模板 | 实现（`audit.ts` 行号） | 结论 |
| --- | --- | --- | --- |
| pending（cancelled） | `已取消，未完成审核` | `:223` 逐字一致 | 符合 |
| pending（无 ai） | `尚未审核，点击下方按钮开始。` | `:225` 逐字一致（含句号） | 符合 |
| processing | `AI 审核中…` | `:227` 逐字一致（省略号） | 符合 |
| failed | `item.error ?? 'AI 审核失败'`；不可读 → `AI 未能读出图片文字（readable=unreadable），请人工复核该图片` | `:228` + `:168` / `:203-206` | 符合 |
| passed + `readable==='partial'` | `AI 审核通过（部分文字可读，未发现风险）` | `:235` 逐字一致 | 符合 |
| passed + 灰度 k>0 | `AI 审核通过（另有 k 项灰度提醒，可保留需补备注）` | `:236` 逐字一致 | 符合 |
| passed 默认 | `AI 审核通过：未发现违规风险（转写 N 行）` | `:237` 逐字一致（N=`quotes.length`） | 符合 |
| violation + hits=0 | `AI 判定红线必改（未定位到具体表述），请人工复核` | `:241` 逐字一致 | 符合 |
| violation + 含 `ai-direct` | `AI 判定红线必改（红线/高）：N 处命中 · 规则命中 X 处 / AI 直接识别 Y 处` | `:242-243` 逐字一致（`X = count - directCount`，`Y = directCount`） | 符合 |
| violation + 全转写命中 | `N 处命中 · 最高风险「{红线\|高}」（AI 转写经规则库复核）` | `:245-246`，标签取 `highestRiskTier` → `RISK_TIER_LABEL`（4→红线 / 3→高 / 2→中 / 1→低） | 符合 |
| suspected + hits=0 | `AI 判定有风险（中/低），未定位到具体表述，请人工复核` | `:250` 逐字一致 | 符合 |
| suspected + 全低置信度 | `N 处疑似命中（AI 转写·低置信度），建议人工复核` | `:251-253`（要求 `allLowConfidence && directCount===0`） | 符合 |
| suspected + 含 `ai-direct` | `AI 判定有风险（中/低）：N 处命中，建议人工复核` | `:255` 逐字一致 | 符合 |
| suspected 默认（全转写） | `N 处疑似命中（AI 转写经规则库复核，中/低风险），建议人工复核` | `:256` 逐字一致 | 符合 |

**测试覆盖补记**：`audit.test.ts` 的 `describeVerdict` 分组（`:364-425`）覆盖了 pending / failed 兜底 / passed 默认 / violation 含 direct / violation 全转写 / suspected 全低置信度 / suspected 默认；**未单独断言**「violation 未定位」「suspected 未定位」「suspected 含 direct」「passed+partial」「passed+灰度」「pending cancelled / skipped」六行模板（其中 #7 #9 #12 #14 #15 #5 由真值表用例的 `verdict` 断言间接覆盖）。QA 已在新增的 `audit-boundary.test.ts` 中补齐「violation 未定位」「suspected 未定位」「suspected 含 direct」「skipped 无 reason」「failed 直出」等分支。

---

## 4. 其余模块逐项对照

### 4.1 `AiSettings` v3（`src/lib/aiSettings.ts`）

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| 存储版本 3、key `tushan.ai.v1`、Key 独立 `tushan.ai.key.v1` | 符合 | `aiSettings.ts:28-31` |
| 结构仅 `{version, model, baseUrl, detail, rememberKey}`，`normalizeAiSettings` 只回 5 字段（丢弃 `enabled` / `always`） | 符合 | `aiSettings.ts:104-113`、`130-139` |
| v1 / v2 / 无 version → 归一化后**回写 v3**；v3 不重复回写；非法 JSON / 非对象不回写、直接默认 | 符合（`legacy = parsed !== null && parsed.version !== 3`） | `aiSettings.ts:156-183` |
| 回写异常静默（存储不可用 / 配额异常不抛错） | 符合 | `aiSettings.ts:141-154`、`156-183` try/catch |
| `isAiReady` 只看 apiKey（无 enabled / always） | 符合 | `aiSettings.ts:225-227` |
| `saveAiSettings` 按 `rememberKey` 写 local/session 并清另一侧 | 符合 | `aiSettings.ts:185-206` |

### 4.2 `rematchItemWithRules`（`src/lib/ruleSuggestion.ts`）

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| 无 `ai` 或无 `quotes` → 原样返回（不重算状态） | 符合 | `ruleSuggestion.ts:567-580` 区间（提前 return） |
| 有 `quotes` → `matchAiQuotes` → `mergeAiResults([], newQuoteHits, directHits)` → `deriveStatusFromAi`（可升可降） | 符合 | `ruleSuggestion.ts:567-640` |
| 返回 `transcriptHitsBefore / After / absorbedDirect / changed` | 符合 | `ruleSuggestion.ts:542-560`（接口）、`:567+` |
| `changed` 同时考虑 matches 与 status | 符合 | `JSON.stringify(merged) !== JSON.stringify(matches) || status !== item.status` |
| 不改 `item.ai` / `humanReview` / 其他图片；failed 时保留 `item.error`，非 failed 时清空 | 符合 | 返回 `{...item, matches, status, error: status==='failed' ? item.error : undefined}` |
| 不发起任何 AI 请求（纯本地复验） | 符合 | 全函数无网络调用；E2E 实测「复验后命中数增加且 requests 不变（5/5）」 |

### 4.3 `App.tsx` 流程

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| `ensureAiReady()` 覆盖三处入口：`startAudit`（`startSingle` 委托）、`handleAiReview`、`handleDemo` | 符合 | `App.tsx:195-201`（定义）、`:343`（startAudit 内前置）、`:589`（handleDemo）、`:761`（handleAiReview） |
| 未配 Key：toast「请先在 AI 设置中配置 DeepSeek API Key」+ 打开设置弹窗 + 返回 false | 符合 | `App.tsx:195-201`；E2E 实测 2 条路径（演示入口、单张 AI Tab 门禁） |
| 批量二次确认：`AI_BATCH_CONFIRM_THRESHOLD = 10`，待审 ≥10 弹 MUI Dialog，会话级 `aiBatchConfirmedRef` 只确认一次，取消返回 false | 符合 | `App.tsx:95`、`115`、`203-217`；`ai.ts:57`；E2E 实测确认框文案、确认前 0 请求、二次开始不再弹 |
| `startAudit` 重置目标项（`status='pending'`、`error=undefined`、`matches=[]`、`ai=undefined`、`humanReview='none'`） | 符合 | `App.tsx:343+` |
| 成功路径：`matchAiQuotes` + `matchAiFindings` + `mergeAiResults([], …)` + `deriveStatusFromAi` + `aiStatusError` | 符合 | `App.tsx` `runAiAssist` 回调段（import 见 `App.tsx:16`） |
| 取消 / 令牌过期：只 `abort`（`aiRunAbortRef` 唯一中止源）+ `runIdRef` 比对，在途项回退 pending、`ai.status='cancelled'`，已完成结果保留 | 符合 | `App.tsx:532-570`（cancelAudit）、`runIdRef` 守卫；E2E 实测「取消后顶栏立即复位 + 在途回退待审核 + 已完成保留」 |
| `finally` 兜底 processing→pending、`runningRef=false`、仅当前 run 才 toast「审核完成：共 N/N 张」/「已取消审核，已完成 X/N 张」 | 符合 | `App.tsx:343+` finally 段；E2E 实测两条 toast |
| 单张 1 次请求（10 张 = 10 次） | 符合 | E2E 实测 `requests=10`、重审 `requests=20` |
| `handleAiReview`：`manualAiId` / `manualAiAbortRef`、图片被移除则丢弃结果 | 符合 | `App.tsx:761+` |
| `handleConfirmRuleDraft`：`unchanged` → 「规则库已包含该表述（「term」），无需重复添加」；无 quotes → 「…该图片无 AI 转写文本可复验…」；delta>0 → 「…当前图片 AI 转写文本已命中 +N 处，判定更新为「…」」；否则「…未命中该表述…」 | 符合（与 arch §6.5 一致） | `App.tsx:850-901`；E2E 实测 delta>0 路径（+1 处，判定更新为「违规」） |
| 批量确认 Dialog `data-testid="ai-batch-confirm-dialog"` / `-ok` / `-cancel`，文案「本次将发送 N 张图片至 DeepSeek AI 审核（数据出境，将产生 token 费用），是否继续？」 | 符合 | `App.tsx:1246-1281` |
| `handleSaveAiSettings` toast「AI 设置已保存」 | 符合 | E2E 实测 |
| 无 OCR 残留（`createOcrWorker` / `terminateGracefully` / `bootAbort` / `preprocessImage` / `ocrMs` / `item.ocr` 等） | 符合 | 见 §5 残留扫描 |
| `startAll` 优先 pending / failed，否则 valid 重审 | 符合 | `App.tsx` `startAudit` 目标选择；E2E 重审 10 张 +10 请求 |

### 4.4 组件

| 组件 | 要求 | 结论 | 证据 |
| --- | --- | --- | --- |
| `TopBar` | 隐私徽标固定「所有图片都会发送至 DeepSeek AI 审核（数据出境）」+ `ai-on` 琥珀色；按钮「AI 设置」+ 状态「已就绪 / 待配置 Key」；label「AI 并发」；导出菜单「CSV · 审核总览（含 AI 转写文本）」无 OCR；`allDone` tooltip 提示重新发送会产生 token 费用 | 符合 | `TopBar.tsx:111`、`134`、`147-152`、`159`；E2E 实测文案 |
| `AiSettingsDialog` | 无启用开关 / 无触发策略；警告条「未配置 API Key，无法开始审核」；四条须知逐字；保存按钮「保存」；未配 Key 保存报错「请填写 DeepSeek API Key：AI 是唯一审核引擎，未配置无法开始审核」；底部提示无离线路径 | 符合（须知④ 末尾括注微小措辞差，见 §8-3） | `AiSettingsDialog.tsx:128-165`、`:262`、`:271` |
| `DetailPanel` | 三 Tab「命中详情 / 转写文本 / AI 审核意见」+ badge（matches / quotes / findings+quotes）；verdict=`describeVerdict`；`最终结论 {FINAL_LABEL}`；无「触发原因」；转写 Tab `.ocr-toolbar/.ocr-text/.ocr-line/.ocr-word(.hl/.low)` + 「AI 转写 N 行 · 平均置信度 X」+「复制全文」+ 置信度/艺术字/位置或「未定位」+ 图例（低置信度<55）；空态「尚无转写文本」（unreadable 附说明）；命中卡片「转写置信度」「位置由 AI 估算」「AI 风险 X」chip；「重新 AI 审核此图」；底部提示「AI 判定结果直接决定图片状态（红线/高→违规，中/低→疑似，合规→通过），请人工复核确认」；未配 Key 时 AI Tab 门禁「未配置 API Key」+「配置 AI 设置」；`data-testid="ai-finding-sink-N"` / `hit-sink-btn`；`SINK_TITLE` 逐字 | 符合 | `DetailPanel.tsx:70`、`193`、`433-437`、`468`、`495`、`508-515`、`521`、`573`、`616-617`、`694`；E2E 实测 |
| `PreviewStage` | 按钮「转写框」，绘制 `item.ai?.quotes` 并跳过 `bbox.w<=0 || h<=0`；副信息 `AI {ms} · 转写 N 行`；失败「审核失败」+「重新 AI 审核」；无 OCR 阶段百分比 | 符合 | `PreviewStage.tsx:130-133`、`:167` |
| `EmptyState` | 首屏「…由 AI 逐张审核（合规意见 + 逐行转写证据）…图片会压缩为 JPEG 发送至 DeepSeek（数据出境，产生 token 费用）」；卖点卡「AI 全图审核 · 规则库协同」；无「图片不上传 / 零外部请求」 | 符合 | `EmptyState.tsx:100`；E2E 实测「空状态无「图片不上传 / 零外部请求」」 |
| `StatsBar` | 「审核失败」卡；`buildReviewHint` 在 tokens>0 时追加 `AI 累计 X tokens`（与「已复核 N」用 ` · ` 连接） | 符合 | `StatsBar.tsx:21-26`、`:44`；E2E 实测「AI 累计 15000 tokens」 |
| `AiRuleDialog` | L192 title 与 L404 底部说明逐字；`data-testid="ai-rule-dialog"/"ai-rule-confirm"/"ai-rule-cancel"`；确认按钮 `isExisting ? '补充到规则库' : '加入规则库'` | 符合 | `AiRuleDialog.tsx:192`、`:199`、`:385-395`、`:404` |
| `RulesDialog` | L158「匹配不到时回退转写原文」 | 符合 | `RulesDialog.tsx:158` |

### 4.5 导出（`src/lib/export.ts`）

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| `OVERVIEW_HEADERS` 17 列，[10]=`审核耗时(ms)`、[12]=`AI 转写文本`、[16]=`AI 审核` | 符合 | `export.ts:42-60`；`export.test.ts` + `export-boundary.test.ts`（CSV 列数 17） |
| `HIT_HEADERS` 28 列，[12]=`转写上下文`、[24]=`命中来源`、[8]=`hitCertaintyLabel` | 符合 | `export.ts:62+`、`:169+`；新增测试断言第 9/13/25 列取值 |
| `OVERVIEW_TRANSCRIPT_MAX_CHARS = 2000`，`truncate(join(' / '), 2000)` 截断加 `…`（总长=2000） | 符合 | `export.ts:40`、`:141-168`；新增测试覆盖 2000/2001 边界与多行 ` / ` 连接 |
| `originLabel` 仅两种取值（`AI 转写复核` / `AI 直接识别`） | 符合 | `export.ts` `originLabel`；新增测试覆盖 origin 缺省兜底 |
| `aiSummary` 覆盖进行中 / 失败 / 未执行 / 已取消 / 结论 | 符合 | `export.ts` `aiSummary`；`export.test.ts` |
| JSON `schemaVersion: 2`，无 `ocr*` 字段、`ai` 对象无 `trigger` | 符合 | `export.ts:310-440`；新增测试断言 JSON 键集合无 `ocrMs/ocrConfidence/ocrText/ocrWords/trigger/ocr` |
| XLSX 5 sheet（审核总览 / 命中明细 / 规则库 / AI 审核意见 / 报告信息），列数 17 / 28 / 规则库 / AI 意见 | 符合 | `export.ts:454-588`；`export.test.ts` |
| 报告信息行名「审核失败 / AI 审核图片数 / … / AI 输入 tokens / AI 输出 tokens / AI 累计 tokens」+「说明」逐字 | 符合 | `export.ts:454-588`；新增测试逐字断言 `INFO_NOTE` |

### 4.6 类型与数据模型（`src/lib/types.ts`）

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| `HitOrigin = 'ai' \| 'ai-direct'`；`MatchHit.origin?: HitOrigin`（可选以兼容历史数据） | 符合 | `types.ts:25`、`:142` |
| `MatchHit.lowConfidence: boolean` 必填 | 符合 | `types.ts:136` |
| 无 `ImageItem.ocr` / `ocrMs`、无 `AiTrigger` / `AiTriggerInput`、`AiAssistResult` 无 `trigger` | 符合 | 残留扫描 0 命中（§5） |
| `AiAssistStatus` 保留 `skipped`（历史兼容） | 符合 | `types.ts` `AiAssistStatus` |
| `OcrResult / OcrWord / OcrLine` 保留并注释为「文本证据模型」 | 符合（arch §1.2 允许） | `types.ts:62-88` |

### 4.7 配置 / 依赖 / 归档

| 要求 | 结论 | 证据 |
| --- | --- | --- |
| `package.json` 无 tesseract.js 依赖；依赖仅 react / mui / lucide / xlsx；devDeps 含 playwright-core / vitest / vite / typescript | 符合 | `package.json` |
| `package-lock.json` 无 tesseract | 符合 | grep = 0 命中 |
| `public/` 仅 `favicon.svg`（无 tessdata / tesseract-core / worker.min.js） | 符合 | `find public -type f` |
| `src/lib/ocr.ts` / `ocrErrors.ts` 不存在 | 符合 | 文件不存在 |
| `.gitignore` 含 `dist/`、`node_modules/`、`qa/legacy-v16/fixtures/large.png` 说明 | 符合 | `.gitignore` |
| `vite.config.ts` 注释已去 OCR；test 仅 `src/**/*.test.ts` | 符合 | `vite.config.ts` |
| `index.html` description 已更新 | 符合 | `index.html` |
| `qa/legacy-v16/` 归档完整（README、*.mjs、*.qa.test.ts、vitest.qa.config.ts、fixtures/downloads/shots/logs、*-result.json，共 201 文件） | 符合（arch §7.4） | `find qa -type f \| wc -l` = 201；`qa/legacy-v16/README.md` 说明归档原因与运行方式 |
| 归档目录不参与 `npm run test` | 符合 | `vite.config.ts` include 仅 `src/**/*.test.ts` |

---

## 5. 残留扫描逐条判定

| 关键词 | 命中位置 | 判定 |
| --- | --- | --- |
| `tesseract` | 仅 `src/lib/matcher.ts:212-213` 注释（说明「无本地 OCR，故不做交叉校验」语义）与 `README.md` 升级说明 | 可接受（注释/文档） |
| `.ocr-*` CSS 类名 | `src/index.css`、`DetailPanel` / `PreviewStage` className | 可接受（arch §1.2 明确允许沿用类名不重命名） |
| `本地 OCR` | 仅 `README.md` 升级说明「不再先本地 OCR 再判断」 | 可接受（历史说明） |
| `图片不上传` / `零外部请求` | 仅 `README.md` 升级说明与测试中「不得包含」断言 | 可接受 |
| `ocrMs` / `ocrText` / `ocrConfidence` / `ocrWords` / `item.ocr` | 仅测试中「不得包含」断言 | 可接受 |
| `deriveStatus(` | 0 命中（唯一入口为 `deriveStatusFromAi`） | 符合 |
| `shouldTriggerAi` / `AI_LOW_CONFIDENCE_THRESHOLD` / `AiTrigger` / `.trigger` | 0 命中 | 符合 |
| `createOcrWorker` / `terminateGracefully` / `cancelSignal` / `bootAbort` / `preprocessImage` / `translateOcrStatus` / `OcrCancelledError` / `ocrErrors` | 0 命中 | 符合 |
| `enabled` / `always`（AI 触发策略） | 仅 `aiSettings.ts` 注释（说明旧字段被丢弃）与测试 | 符合 |
| `识别失败` | 仅 `ai.ts` 错误文案「AI 识别失败，请稍后重试」与 README 升级说明 | 可接受（错误文案，非状态标签；状态标签为「审核失败」） |
| `利于 OCR` | `src/lib/demoImages.ts:237` 注释 | **P2 观察**（arch 要求改「利于 AI 转写」，仅注释） |
| `OCR`（其余注释） | `ai.ts:822-824`「把 quote 当一行 OCR 文本」、`audit.ts:309`、`export.ts:314`、`files.ts:38`「从 ocr.ts 迁入」 | 可接受（注释可后续统一措辞） |

---

## 6. 端到端冒烟（无头 Edge + 路由拦截）

**方式**：`npm run build` → `npm run preview`（4173）→ `playwright-core` 启动本机 Edge 无头 → `page.route('**/chat/completions', …)` 返回构造 JSON（字段名 `lines`，与真实协议一致）→ 断言 DOM / 文案 / 请求次数 / 下载 / console。全程 **61 项检查，61 PASS，0 FAIL**，0 `console.error` / `pageerror`。结束后已 `TaskStop` 停止 preview 并确认 `http://127.0.0.1:4173/` 不可达，临时脚本 `.qa-smoke-v17.mjs` 已删除。

| 分组 | 检查项（实测结果） |
| --- | --- |
| 1. 初始界面 | 空状态；隐私徽标「所有图片都会发送至 DeepSeek AI 审核（数据出境）」；徽标带 `.ai-on`；顶栏「AI 设置」+「待配置 Key」；并发 label「AI 并发」；空状态无「不上传」 |
| 2. 未配 Key 拦截 | 点「生成演示图片并一键体验」→ toast「请先在 AI 设置中配置 DeepSeek API Key」+ 打开设置弹窗 + 显示「未配置 API Key，无法开始审核」+ 未生成演示图 + `requests=0` |
| 2b. 未配 Key 单张门禁 | 上传 1 张 → 详情 AI Tab 显示「未配置 API Key / AI 是唯一审核引擎：未配置 DeepSeek API Key 时无法开始任何审核」+ 不提供「重新 AI 审核此图」+ 点「配置 AI 设置」打开弹窗 + `requests=0` + 清空回空状态 |
| 3. 设置弹窗内容 | 无「启用 / 所有图片都走 AI 主审」开关；含四条「使用前请知悉」；保存按钮「保存」 |
| 4. 配置假 Key | 填 `sk-fake-qa-key` → 保存 → 弹窗关闭 + toast「AI 设置已保存」+ 顶栏「已就绪」 |
| 5. 批量审核（10 张） | 上传 10 张；待审≥10 弹二次确认且文案逐字；确认前 0 请求；确认后 10 张全部「通过」；**恰好 10 次请求**；完成后顶栏复位「开始审核」；统计卡「AI 累计 15000 tokens」 |
| 6. 会话内不重复确认 | 再次开始审核不再弹确认框；重审 10 张 → 请求数 20 |
| 7. 取消语义 | 顶栏立即复位「开始审核」；toast「已取消审核，已完成 1/10 张」；在途项回退「待审核」无「审核中」残留；已完成结果保留 |
| 8. 演示 5 张（5 种构造） | 状态映射 `通过 / 违规 / 审核失败 / 疑似 / 通过`；5 次请求 |
| 9. 详情面板 | 违规图 verdict「AI 判定红线必改（红线/高）：3 处命中 · 规则命中 2 处 / AI 直接识别 1 处」；三 Tab 名称「命中详情3 / 转写文本1 / AI 审核意见2」；转写 Tab 工具条「AI 转写 1 行 · 平均置信度 93」+ quotes 文本 + 高亮 `.ocr-word.hl` + 「复制全文」；AI 审核意见 Tab「问题清单 · 1 项」+ finding + 无「触发原因」+ 总览副信息（模型/耗时/用量/转写 1 行/直接识别 1 处/可读性）；unreadable 图「审核失败」+ verdict 逐字 + 转写空态「尚无转写文本」；灰度图 verdict「AI 审核通过（另有 1 项灰度提醒，可保留需补备注）」 |
| 9b. 规则沉淀 → 立即复验 | 点 `ai-finding-sink-0` → 弹窗预填「错过不再」→ 确认 → 弹窗关闭 + toast「已加入规则库「错过不再」；当前图片 AI 转写文本已命中 +1 处，判定更新为「违规」」→ 命中数 3→4 且 **requests 不变（5/5，无新请求）** |
| 10. 人工复核 | 确认违规 → 队列「已确认」标记 + 最终结论「违规」；撤销 → 标记消失 |
| 11. 导出 | 导出菜单无「OCR」（「CSV · 审核总览（含 AI 转写文本）」）；JSON 下载成功；CSV 总览下载成功 |
| 12. 控制台 | 全程无 console error / pageerror |

---

## 7. 源码缺陷清单

### P0（阻断）：无

### P1（严重）：无

### P2（观察项，不阻塞验收，建议排期）

| # | 位置 | 描述 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| P2-1 | `src/lib/demoImages.ts:237` | 注释仍写「利于 OCR」，arch 要求改为「利于 AI 转写」 | 仅注释 | 顺手改注释 |
| P2-2 | `src/lib/ai.ts:198`（系统提示词第 4 条） | 提示词中仍含 v16 措辞「只做疑似标注：最终是否违规由人工复核确认」等，与 v17「AI 结论直接定级」口径不完全一致 | 仅影响模型语气；输出 schema（`lines` / `findings` / `overall`）与本地判定路径均已按 v17，实测无功能差异 | 下次改动提示词时统一措辞 |
| P2-3 | `src/lib/export.ts`（`buildReportJson` 命中对象） vs `src/lib/audit.ts:89-97` | 同一 JSON 对象里 `origin` 输出 `hit.origin ?? 'ai'`（兜底 `'ai'`），而 `definite: hitIsDefinite(hit)` 对 `origin` 缺省的命中返回 `false` → 历史数据两字段口径略不一致 | 仅 v16 遗留数据（无 `origin`）可能出现 `origin='ai'` 且 `definite=false`；v17 运行时命中恒带 `origin`，不影响新数据与状态推导 | 可接受；若追求一致性，`buildReportJson` 内对 `origin` 缺省时按 `ai` 计算 `definite` |
| P2-4 | `src/lib/audit.ts:145-155` | 「低置信度转写命中」在同处合并吸收 `ai-direct` 红线命中时，`hitRiskTier` 封顶为 2 → 状态落「疑似」；PRD §7.2「转写中 + direct 红线 → 4 → 违规」在低置信度交叉场景存在口径边界 | 边界场景，架构未单独规定；当前行为与 arch「低置信度封顶」文字一致。已在 `audit-boundary.test.ts` 固化当前行为并注释 | 建议产品/架构确认是否需要「低置信度 + direct 红线仍判违规」的例外 |
| P2-5 | `src/lib/ai.ts:822-824`、`audit.ts:309`、`export.ts:314`、`files.ts:38` | 注释仍用「OCR 文本」「从 ocr.ts 迁入」等历史表述 | 仅注释 | 可后续统一为「转写文本」 |

> 说明：以上均未发现与 PRD §7.4 / arch §3、§6 的**行为级**偏离。QA 未修改任何源码。

---

## 8. 文档偏差（README / 文档一致性）

| # | 位置 | 偏差 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| D-1 | `README.md:330` | 响应示例写 `"quotes": [{ "text": … }]`，而**实际协议字段为 `lines`**（系统提示词 `src/lib/ai.ts:192` 输出 `lines`；`parseAiExtraction` 只读 `root.lines`，无 `quotes` 兜底；`README` 全文无 `lines` 字样） | 若按 README 自建代理 / 调试，模型返回 `quotes` 会被忽略 → 转写文本为空 | **建议改为 `lines`**（文档级修订） |
| D-2 | `README.md:24`、`:515` | 写「13 个测试文件、384 个用例」——工程师交付时**准确**；QA 新增 4 个边界测试文件 41 例后实际为 17 文件 425 例 | 数字不同步 | 由主理人决定：可更新 README 数字，或注明 4 个文件为 QA 附加验证用例 |
| D-3 | `src/components/AiSettingsDialog.tsx:156` | 须知④ 末尾为「公用电脑请关闭「在本机记住 API Key」。」，arch §6.3 为「公用电脑请关闭「记住 API Key」。」 | 语义一致，且界面 checkbox 文案正是「在本机记住 API Key（取消则仅本次会话有效）」 | 可保留（更贴近界面文案）；或按 arch 逐字 |
| D-4 | `README.md` 升级说明 | 「不再『先本地 OCR 再判断』」等历史说明性提及 | 属于升级说明，非功能描述 | 可接受 |
| D-5 | `qa/legacy-v16/`（201 文件） | 归档完整但体积较大（fixtures / downloads / shots / logs） | 仅仓库体积 | 可接受（`.gitignore` 已忽略大夹具 `fixtures/large.png`） |

---

## 9. QA 独立补充测试清单（新增 4 文件 41 例，全部通过）

| 文件 | 用例数 | 覆盖点（现有套件未覆盖或覆盖较弱的边界） |
| --- | --- | --- |
| `src/lib/__tests__/audit-boundary.test.ts` | 17 | 低置信度 **54 / 55 边界**（经 `matchAiQuotes` 真实构造：54 → 封顶疑似，55 → 不封顶）；同处合并取高档（severity 中 + aiRiskLevel 红线 → 4）；**低置信度转写命中吸收 direct 红线 → 封顶 2 → 疑似**（固化当前行为，注释说明待产品确认）；`ai.overall` 缺失兜底；unreadable 优先级（命中 > overall > 不可读）；`describeVerdict` 分支交叉：全 direct 违规（`规则命中 0 处`）、低置信度 + direct、混合低置信度、skipped 无 reason、failed 直接返回、violation/suspected 未定位 |
| `src/lib/__tests__/export-boundary.test.ts` | 12 | 2000 / 2001 截断边界（总长 = 2000，超出加 `…`）；多行 ` / ` 连接；无 ai 时为空；JSON `schemaVersion: 2` 且无 `ocrMs / ocrConfidence / ocrText / ocrWords / trigger / ocr` 键；`ai: null`；`quotes` 完整输出；`origin` 缺省兜底 `origin='ai'` 但 `definite=false`（注释说明，对应 P2-3）；summary 口径；命中明细第 9 / 13 / 25 列；CSV 文本列数 17 / 28；报告信息「说明」逐字 `INFO_NOTE` 与行名 |
| `src/lib/__tests__/aiSettings-boundary.test.ts` | 6 | v3 残留 `enabled / always` 被忽略且**不回写**；v1 `rememberKey=false` + session key 保留；旧版字段非法时回写恰好 5 键；`version` 为 `'2' / undefined / null / 0` 均迁移；非法 JSON 不回写；v3 缺字段补齐不回写 |
| `src/lib/__tests__/rematch-boundary.test.ts` | 6 | 低置信度转写命中高规则 → 疑似；**复验降级**（violation → suspected）；`ai.status='error'` 带 quotes → failed 且 `error` 保留（需 `item.error` 已存在）；failed → 非 failed 清空 `error`；不改 `ai` / `humanReview` / 原 item；同处 direct 吸收且红线仍违规 |

**QA 测试自身修正记录（路由 = QA，已自修）**

1. `export-boundary.test.ts` 首跑失败：`hits[0].definite` 期望 `true` 实为 `false` —— `hitIsDefinite` 严格比较 `origin==='ai'`，fixture 为「origin 缺省的历史命中」。判定为**测试期望错误**（v17 运行时命中恒带 `origin`），已改为期望 `false` 并加注释，同时新增「`origin` 显式 `'ai'` → `definite=true`」断言。该点同时作为 P2-3 记入报告。
2. `rematch-boundary.test.ts` 首跑失败：`result.item.error` 为 `undefined` —— `rematchItemWithRules` 在 failed 状态保留 `item.error`，但 fixture 未设置 `item.error`。判定为 **fixture 缺陷**，已补齐 `error` 并新增「failed → 非 failed 清空 `error`」用例。

---

## 10. 验收 checklist（PRD §14 / arch §7）核对

| 项 | 结论 |
| --- | --- |
| 真值表 §7.4 的 19 行各有用例（单测 + mock 端到端） | ✅ 19/19 单测各 1 例（`audit.test.ts:202-362`）+ E2E 覆盖 #1 #5 #8 #11 #13 #14 #16 类场景 |
| `describeVerdict` 14 行模板逐字 | ✅ 逐行一致（§3.2） |
| `hitCertaintyLabel` 四类 + direct 兜底 | ✅ |
| `hitIsDefinite` 语义收窄且不参与状态推导 | ✅ |
| `AiSettings` v3 迁移 + 回写 + 不回写 | ✅（22 + 6 例） |
| `rematchItemWithRules` 本地复验（可升可降、吸收 direct） | ✅（8 + 6 例 + E2E 9b） |
| `ensureAiReady` 三处入口 | ✅（代码 + E2E 2 条路径） |
| 批量二次确认 ≥10 + 会话一次 | ✅（E2E） |
| 取消：顶栏复位 + 在途回退 + 已完成保留 | ✅（E2E） |
| 单张 1 次请求 | ✅（E2E：10 张 = 10 次；重审 +10） |
| 导出 17 / 28 列、2000 截断、`schemaVersion: 2`、5 sheet | ✅（13 + 12 例） |
| `dist/` 无 tesseract 残留、`public/` 清理 | ✅ |
| `package.json` / lock 无 tesseract、`.gitignore`、`vite.config.ts`、`index.html` | ✅ |
| `qa/legacy-v16` 归档完整且不参与测试 | ✅ |
| 残留关键词扫描 | ✅（§5，仅注释/文档级） |
| README 与实现一致 | ⚠️ 1 处偏差（D-1 `quotes` → `lines`），1 处数字待同步（D-2） |

---

## 11. 最终判定与路由

- **判定：通过**。v17 改造的判定单一入口、状态真值表、文案模板、设置迁移、复验、导出、组件与依赖清理均与 PRD/架构一致；构建与测试全部通过；端到端 61 项检查全部通过。
- **源码缺陷：无 P0 / 无 P1**；P2 观察 5 条（均不阻塞，见 §7）。
- **路由：`NoOne`** —— 无源码缺陷需要工程师返工；测试代码问题全部出自 QA 新增用例，已由 QA 自行修复；文档偏差（D-1 / D-2）为 README 修订建议，由主理人决定是否安排。
- **交付物**：本报告 `docs/qa-report-v17-remove-ocr.md`；新增测试文件 4 个（`audit-boundary.test.ts`、`export-boundary.test.ts`、`aiSettings-boundary.test.ts`、`rematch-boundary.test.ts`）。
- **未改动**：源码 0 修改、未 `git commit/push`、未改 `docs/prd-v17-remove-ocr.md` 与 `docs/arch-v17-remove-ocr.md`；临时 E2E 脚本已删除，本地 preview 服务已停止（端口 4173 已确认关闭）。
