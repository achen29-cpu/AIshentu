# v16 独立验证报告 · 方案 A：默认全量 AI 主审 + token 用量统计

- 验证人：QA（严过关 / software-qa-engineer）
- 验证时间：2026-12-18
- 被测构建：`dist/assets/index-ByM6ls1X.js`（973,239 B）+ `dist/assets/index-Et2CVUKQ.css`（48,753 B），由 `http://127.0.0.1:4173/`（vite preview）提供；`qa/regress.mjs` 新鲜度守卫：`dist=2026-12-18T09:55:52Z ≥ src=2026-12-18T09:55:02Z` → ok
- 验证方式：独立单测（QA 自有 vitest 配置）+ 独立 E2E（Playwright，全 mock 不出网）+ 全量回归（工程单测 / QA 单测 / verify.mjs / regress.mjs）
- 结论：**通过，可发布**（无 P0 / P1；2 项 P2 属设计取舍，5 项 P3 记录在案）

---

## 一、需求逐条结论

| # | 需求（方案 A） | 结论 | 验证证据 |
|---|---|---|---|
| 1 | `always` 默认 true（`enabled` 仍默认 false） | ✅ 通过 | 单测 `ai-always.qa.test.ts`「常量契约…」；E2E `A1`（全新存储 → 弹窗默认勾选、保存后 `{version:2, always:true, enabled:false}`） |
| 2 | 旧版 v1 载荷一次性迁移为 `always=true` + `version:2` 回写 | ✅ 通过 | 单测 21 例（v1 always:false / 缺 version / version 字符串 "2" / 损坏 JSON / 空串 / 非对象 / getItem 抛错 / setItem 抛错 / 保留其余字段 / 不含 apiKey / 不破坏 key）；E2E `A2` |
| 3 | 已是 v2 且显式 `always:false` 不回改、不重复回写 | ✅ 通过 | 单测「已 v2 且显式 always:false → 不回改，也不重写存储（字节级不变）」+ 幂等二次加载；E2E `A5`（保存 always=false → 再审 0 次请求） |
| 4 | 默认全量下每张图各 1 次 AI 主审，`trigger='always'` | ✅ 通过 | E2E `A3a`（OCR 正常通过的图仍触发，恰好 1 次请求、页签「触发：全部图片识图」）、`C1`（2 张图 = 2 次请求） |
| 5 | tokens 采集（响应 usage，多次尝试累加） | ✅ 通过 | 单测 37 例：`parseAiUsage` 畸形 11 例 + `requestAiVision` 回调时机 10 例 + `requestAiExtraction` 累加 10 例 + `runAiAssist` ok/error/cancelled 6 例 |
| 6 | AI 页签展示 tokens 用量 | ✅ 通过 | E2E `A3b`：`用量 输入 1200 / 输出 180 tokens`（与 mock usage 一致） |
| 7 | 汇总 / 导出带 tokens（JSON + XLSX 三行） | ✅ 通过 | 单测：`computeReviewSummary` 8 例（ok/error/skipped/无 usage/多图/原值不重算）、导出 5 例；E2E `A4a`（JSON）、`A4b`（XLSX 报告信息三行）、`C1`（2 图累加 2400/360/2760） |
| 8 | 全量模式下的隐私徽标 / 文案 | ✅ 通过 | E2E `A3c`（全量文案）、`A5`（回退旧文案）、`A6`（回本地处理文案）；`A1`（弹窗文案含「AI 主审」） |
| 9 | AI 命中仍为「疑似」不升级违规；灰度不生成命中 | ✅ 通过 | E2E `A3d`：红线 finding → 1 条 `ai-direct` 卡片「疑似（AI 直接识别）」，灰度 finding 只在问题清单、不生成命中，图片状态 `suspected` 非 `violation` |
| 10 | 全量模式下 OCR 失败仍优先 `trigger='ocr-failed'` | ✅ 通过 | E2E `A8`（tessdata 404：`trigger='ocr-failed'`，仍 1 次请求） |
| 11 | AI 未开启 / 开启但无 Key 的行为不退化 | ✅ 通过 | E2E `A6`（enabled=false、always=true → 0 次请求、徽标「本地处理」）、`A7`（无 Key → `skipped / always / 未配置 API Key`、0 次请求、顶栏「待配置 Key」） |
| 12 | 请求体契约不变（非思考模式等） | ✅ 通过 | E2E `A9`：`thinking={type:disabled}`、`max_tokens=12288`、`response_format={type:json_object}`、`temperature=0`、图片 `data:image/jpeg;base64`（51 KB）、user 文本含「【本次启用的规则库…builtin-」 |
| 13 | 无 console error / pageerror | ✅ 通过 | E2E `A10`/`B1`/`C2`/`G2`：pageErrors 0、consoleErrors 0 |

---

## 二、工程师改动逐项复核（只读，未改 src）

| 文件 | 复核结论 |
|---|---|
| `src/lib/aiSettings.ts` | `AI_SETTINGS_STORAGE_VERSION=2`（:30）、`DEFAULT.always=true`（:38）、`normalizeAiSettings` 的 `always: source.always !== false`（:111）、`loadAiSettings` 迁移判定 `parsed !== null && parsed.version !== 2`（:169）→ 强制 `always:true` 并 `writeStoredPayload`（:179-180）、`saveAiSettings` 恒写 version 2（:133）。**与报告一致**；迁移回写走 `buildStoredPayload`（不含 apiKey），失败静默（:144-151） |
| `src/lib/types.ts` | `AiUsage`（:241）、`AiAssistResult.usage?`（:271）、`ReviewSummary.aiPromptTokens/aiCompletionTokens/aiTotalTokens`（:352-357）。**与报告一致** |
| `src/lib/ai.ts` | `parseAiUsage`（:1113-1124，prompt/completion 必须有限且 ≥0，total 缺失或非法 → 求和）；`AiRequestOptions.onUsage?`（:1297）；回调在 payload 解析成功之后、`extractAiContent` 之前（:1364-1365）；`requestAiExtraction` 用 `recordUsage` 累加（:1437-1442）、成功带 `usage`（:1458）、失败挂 `finalError.usage`（:1484-1486）；`runAiAssist` ok 带 usage（:1596）、error 带 usage（:1615）、cancelled 不带（:1602）。**与报告一致** |
| `src/lib/audit.ts` | `computeReviewSummary` 初始 0（:173-175），循环内只要有 `item.ai?.usage` 就累加（:200-205），**不限 `ai.status`**。**与报告一致** |
| `src/lib/export.ts` | JSON `items[].ai.usage`（无 usage → `null`，:388-392）；XLSX「报告信息」三行（:569-571）。**与报告一致** |
| `src/components/AiSettingsDialog.tsx` | 4 处文案改「AI 主审」语义（:147、:156、:238、:286），`data-testid="ai-always-checkbox"` 未变（:236）。**与报告一致** |
| `src/components/TopBar.tsx` + `src/App.tsx` | `aiAlways` prop（TopBar:33/105，App:1281）；`aiEnabled && aiAlways` → 全量徽标（TopBar:131-138），`always=false` 保持旧文案（:141-147）；`ai-status` 按钮文字仍「AI 兜底」（:171）。**与报告一致** |
| `src/components/DetailPanel.tsx` | `ai-summary-sub` 在 ms 之后插入 `· 用量 输入 X / 输出 Y tokens`（:566-570），仅 `ai.usage` 存在时渲染。**与报告一致** |
| `qa/verify.mjs`（工程师维护，我未改） | B17 块（B17.1 默认勾选 + version 2、B17.2 v1 迁移、B17.3 全量主审 + tokens）与 B14/B16 显式 uncheck always 均存在；全量跑通（195 PASS） |
| `README.md` | 新增「方案 A：默认全量 AI 主审（v16）」小节（:458-）、配置表 :262/:278/:283 已更新、测试清单 :498-513 已更新。**与报告一致** |

> 复核结论：工程师报告中的 10 项描述**全部与源码一致**，未发现夸大或漏报。

---

## 三、验证数字（串行执行）

| 步骤 | 命令 | 结果 |
|---|---|---|
| 1 | `node qa/verify-ai-always.mjs`（新增，QA 独立 E2E） | **PASS 20 / FAIL 0 / INFO 0**；mock 拦截 4 次 `/chat/completions`；外部请求 0；pageErrors 0；consoleErrors 0 |
| 2 | `npx vitest run`（工程单测） | **14 文件 / 354 例全绿** |
| 3 | `npx vitest run --config qa/vitest.qa.config.ts`（QA 单测） | **7 文件 / 516 例全绿**（原 6 文件 / 437 例：修正 2 例 + 新增迁移 5 例 + 新增 `ai-always.qa.test.ts` 74 例） |
| 4 | `node qa/verify.mjs`（工程师全量 E2E） | **PASS 195 / FAIL 0 / INFO 6**；外部请求 0；pageErrors 0 |
| 5 | `node qa/regress.mjs`（回归总控） | **结论 PASS**（dist 新鲜度 ok；QA 单测 516 通过；取消竞态 0 卡死；verify.mjs 195/0/6，用时 194s） |
| 附 1 | `node qa/verify-ai.mjs`（适配后重跑） | **PASS 52 / FAIL 0 / INFO 0**；外部请求 0 |
| 附 2 | `node qa/verify-paste.mjs`（适配后重跑） | **PASS 32 / FAIL 0 / INFO 1**；外部请求 0 |
| 附 3 | `node qa/verify-rule-sink.mjs`（适配后重跑） | **PASS 28 / FAIL 0 / INFO 4**；外部请求 0 |

产物：`qa/verify-ai-always-result.json`、`qa/logs/verify-ai-always.log`、`qa/shots/80-*.png`（80/81/82/83/84/85/86/87/88 共 9 张）。

---

## 四、QA 自有文件的适配与新增（仅改 `qa/` 下 QA 文件）

### 1) `qa/ai-fallback.qa.test.ts`（修正 2 例 + 补 5 例迁移断言）
- 「默认配置」用例：`always` 断言 `false → true`，并新增 `AI_SETTINGS_STORAGE_VERSION === 2`；
- 「保存后…」用例：落盘 `stored.version` 断言 `1 → 2`；
- 新增 `describe('QA · aiSettings v1→v2 一次性迁移（v16 方案 A）')`：v1 always:false 迁移、缺 version 字段迁移、已 v2 显式 false 不回改、迁移不破坏 Key（local/session 两侧）、setItem 抛异常时仍返回 always=true。

### 2) `qa/ai-always.qa.test.ts`（新增，74 例，全部通过）
- aiSettings 迁移边界 21 例：v1 always:false / 缺 version / `version:"2"`（严格 `!==`）/ v2 显式 false 不回写（字节级）/ v2 缺 always → true / 损坏 JSON / 空串 / 非对象载荷（`[]`、`"text"`、`123`、`null`、`true`）/ getItem 抛错 / setItem 抛错 / 字段保留 + 回写不含 apiKey / 不破坏 Key / v1 缺 always / v1 always 为 1·"false"·0·null / `normalizeAiSettings` 非布尔 always（0、"false"、null、undefined、""、NaN、[]、{}）/ null·undefined 入参 / save 写 version 2 / 未传 always 落盘 true / save→load 往返 / 无 window 环境；
- `parseAiUsage` 11 例：usage 缺失·非对象（字符串/数字/数组/null/true）、prompt 字符串数字·布尔·null、completion 非法、负数、NaN/±Infinity、total 缺失、total 非法（"1200"/-1/NaN/null/{}/[]/true）、0 值、多余字段忽略、total 小于求和时按原值；
- `requestAiVision` 回调时机 10 例：正常、empty、length 截断、content_filter、payload.error、usage 非法、非 JSON 响应体、429（带 usage 也不采）、已 abort、`onUsage` 自身抛错（向上传播）；
- `requestAiExtraction` 累加 10 例：单次带 usage、无 usage 不带字段（`'usage' in result === false`）、截断后重试累加、仅重试有 usage、400 兼容重试（并校验第二请求体去掉 thinking/response_format）、两次失败累加挂在 error.usage、两次失败无 usage、401 不重试且不采 usage、parse 失败累加、等待重试期间 abort；
- `runAiAssist` 6 例：ok 带 usage / ok 无 usage / error 两次累加 / error 无 usage / cancelled 不带 usage / 进入前已 abort 0 次请求（node 环境用极简 canvas/Image 桩，不联网）；
- `computeReviewSummary` 8 例：空队列、ok、error（也计成本）、skipped（口径不限 status）、无 usage 不计、多图混合累加、totalTokens 取原值不重算、不影响其它 AI 统计；
- 导出 5 例：JSON 透传、无 usage → `null`（字段仍在）、无 ai → `ai: null`、XLSX 三行数值（多图累加）、XLSX 全无 usage → 三行均为 0；
- 命中语义 3 例：`hitIsDefinite(ai / ai-direct)` 恒 false、`shouldTriggerAi` 的 `always` 与 `ocr-failed` 优先级、`AiAssistResult.usage` 可选性编译期检查。

### 3) 既有 E2E 适配（新默认 always=true 会多发请求，凡「仅兜底」语义必须显式关闭）
| 脚本 | 改动 | 原因 |
|---|---|---|
| `qa/verify-ai.mjs` | ① `AI_SEED` 改为 `version: 2, always: false`；② A5 断言 `version === 1 → 2` 并追加 `always === true`；③ A12 前的保存步骤显式 `uncheck('[data-testid="ai-always-checkbox"]')`；④ S3/S6 的 `seedAlways` 由 version 1 改 version 2 | S2/S4/S5 验证「仅兜底」（`D1` 断言 0 次请求、`A12` 断言 `trigger='no-text'`）；写成 version 1 会被迁移强制 always=true |
| `qa/verify-rule-sink.mjs` | seed `version: 1 → 2`（保留 `always: false`） | A1 断言「已开启但仅兜底 → 0 次 AI 请求」 |
| `qa/verify-paste.mjs` | seed `version: 1 → 2`（`always: true` 不变） | 语义等价，避免每次加载多一次迁移回写 |

### 4) `qa/verify-ai-always.mjs`（新增，QA 独立 E2E，20 项检查）
会话 A（默认全量）：`A1` 默认勾选 + 文案 + version 2 ／ `A2` v1 迁移 ／ `A3a` 1 次请求 + trigger=always + 落盘 ／ `A3b` tokens 展示 ／ `A3c` 全量徽标 ／ `A3d` 红线→疑似、灰度不生成命中 ／ `A9` 请求体契约 ／ `A4a` JSON ／ `A4b` XLSX 三行 ／ `A5` 关闭全量 → 0 次请求 + 徽标回退 ／ `A6` enabled=false → 0 次请求 ／ `A7` 无 Key → skipped ／ `A10` 无错误。
会话 B：`A8` OCR 失败优先 `ocr-failed`、`B1` 无错误。
会话 C：`C1` 2 张图各 1 次主审 + tokens 累加 2400/360/2760、`C2` 无错误。
收尾：`G1` 外部请求 0、`G2` pageerror 0、`G3` 所有被拦截请求的 Authorization 均为假 Key `sk-test-qa-always`。

---

## 五、发现的问题

### P0（阻断发布）：无
### P1（严重）：无

### P2（需产品/主理人确认，非实现缺陷）
1. **升级静默扩大数据出境与成本范围**：v1 迁移会覆盖用户「显式关闭全量、只想兜底」的选择（`src/lib/aiSettings.ts:169-181`）。实测 `A2`：预置 `{version:1, always:false}` → 刷新后 `{version:2, always:true}`。对已开启 AI 的老用户，升级后**每一张图**都会发送至 DeepSeek 且产生 token 费用，而产品内**没有任何一次性提示**（README 有说明，但用户不一定读）。
   - 复现：localStorage 写 `{version:1,enabled:true,always:false,rememberKey:true}` + 存 Key → 刷新 → 审核任意 OCR 通过图 → 发 1 次请求。
   - 期望（建议，不阻断）：升级后首次进入时给一次 toast / 弹窗提示「已默认开启全量 AI 主审，可在设置中关闭」。属产品决策，**本轮按设计实现，不作为缺陷要求工程师修改**。
2. **XLSX「报告信息」三行 tokens 在「AI 未开启」时恒为 0 且无口径说明**：三行与「AI 识图图片数」并列，但没有说明 tokens 含失败/跳过尝试（`audit.ts:200-205` 不限 status）。若财务/运营按此估算成本，需知道「失败尝试也计费」。建议（可选）：说明列追加一句或 README 已说明即可。当前 README :561 已写明口径，**建议保持现状**。

### P3（记录在案，不影响发布）
1. **前向兼容**：`legacy = parsed !== null && parsed.version !== AI_SETTINGS_STORAGE_VERSION`（`aiSettings.ts:169`）用 `!==`，未来若出现 `version: 3` 的载荷会被当作旧版降级回 version 2 并强制 `always=true`（已 v2 的降级不会触发，但 v3 → v2 会）。建议将来改 `parsed.version < 2` 之类的单调判定。
2. **`parseAiUsage` 不做整数/一致性校验**（`ai.ts:1113-1124`）：`prompt_tokens: 1.5` 会被接受并在 UI 显示「用量 输入 1.5」；`total_tokens` 小于 `prompt+completion` 时按接口原值透传。真实接口返回整数，风险低。
3. **`onUsage` 回调抛错会中断本次识别**（`ai.ts:1364-1365` 无 try/catch）：异常被 `requestAiExtraction` 归为 `unknown` 且不重试。当前唯一调用方 `recordUsage`（闭包累加）不会抛错，风险极低；已用单测锁定该行为（`onUsage 自身抛错 → 异常向上传播`）。
4. **措辞轻微不一致**：弹窗标题「AI 识图兜底（DeepSeek）」、顶栏按钮「AI 兜底」+ `title="…（默认关闭…）"`（`TopBar.tsx:168`）在默认全量语义下略陈旧。本轮需求明确「`ai-status` 按钮文字仍『AI 兜底』」，仅记录。
5. **迁移回写发生在 React 渲染期**（`App.tsx:143` 的 `useState(() => loadAiSettings())` 初始化器内写 localStorage）：属渲染期副作用；因幂等（回写后 version=2，二次加载不再写）实际无影响，StrictMode 双渲染下仅多一次读。

### 验证过程中的一次自纠（属测试代码问题，按「路由到 QA 自己」处理）
- 首次跑 `verify-ai-always.mjs` 时 `A3d` FAIL：断言用了 `card.quote === '航天级钛合金'`，实际渲染为 `“航天级钛合金”`（带中文引号）。**源码行为正确**（1 条 ai-direct 疑似命中、灰度不生成命中、状态 suspected），是断言写法问题 → 已改为 `includes(...)`，重跑 PASS。未改动 src。

---

## 六、未覆盖 / 局限

1. **全 mock**：所有 `api.deepseek.com` 请求由 `page.route` 拦截，未验证真实接口的 `usage` 字段结构、真实计费与真实延迟（真实接口若返回 `usage: null` 或字段改名，`parseAiUsage` 会静默返回 null，UI 不显示用量——已由单测覆盖该分支，但无真实样本）。
2. **未做性能/成本压测**：全量模式 N 张图 = N 次请求（每张一次压缩 + 一次网络），本轮只验证 1 张 / 2 张的正确性，未测 50+ 张的耗时、并发与 429 限流叠加。
3. **未验证真实大图边界**（> 32 MiB data URL、超时 90s、`detail=low` 请求差异）在本轮的端到端表现——由工程单测覆盖。
4. **未改 src、未跑 `npm run build`**（按约束）：dist 由工程师构建；我已核对 dist 资源名/大小/内容（含「AI 主审」「AI 累计 tokens」「用量 输入」字符串）与源码一致。
5. **未验证多标签页并发写 localStorage**（两标签页同时迁移/保存）——迁移幂等，理论上只会多写一次相同载荷。

---

## 七、发布建议

- **可以发布**。功能实现与工程师报告一致，默认值/迁移/tokens/文案/导出/命中语义全部有独立单测与独立 E2E 双重覆盖，零外部请求、零 pageerror、零 console error。
- 发布前建议（非阻断）：在更新说明/README 顶部提醒「升级后默认每张图都会发送至 DeepSeek 主审，如需仅兜底请到 AI 设置中取消勾选」；对应 P2-1。
- 后续迭代可顺手处理 P3-1（版本单调判定）与 P3-4（文案统一为「AI 主审」）。
