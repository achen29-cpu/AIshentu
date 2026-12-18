# 图审哨兵 · v13「DeepSeek AI 识图兜底」独立验证报告

- 验证人：QA 工程师（严过关 / software-qa-engineer）
- 验证时间：2026-12-18 00:00 – 00:36（含首轮缺陷发现、修复后回归、最终构建正式复验）
- 被测构建：`dist/assets/index-DKiRpPfZ.js`（918,581 B）+ `index-BlDnCAs0.css`（39,410 B），2026-12-18 00:23:00 构建（`src` 最新改动 00:22:17，dist 不落后于 src）；预览服务 `http://127.0.0.1:4173/` 实际返回该 hash
  - 注：工程师/主理人通知中的 hash 为 `index-C-S0CPdJ.js`（00:15 构建）；工程师在 00:21–00:22 又把 `matchAiQuotes` 移入 `src/lib/ai.ts` 并补了 3 个单测后于 00:23 重新构建，产物 hash 变为 `index-DKiRpPfZ.js`（字节数相同）。本报告全部数据均在 4173 实际提供、且 `regress` 新鲜度守卫确认不落后于 src 的 `index-DKiRpPfZ.js` 上取得。
- 验证方式：**只读独立验证，不修改 `src/`**；全部 AI 请求通过 `page.route` mock，并对 `https://api.deepseek.com/**` 额外挂 abort 兜底路由，**零真实外网**
- 最终结论：**PASS**（发现并推动修复 1 个 P1 源码缺陷后，在最终构建上完成二轮回归 + 正式复验，全绿；无遗留缺陷）

---

## 1. 结论摘要

| 验证项 | 结果 |
| --- | --- |
| 独立 E2E（`qa/verify-ai.mjs`，7 个隔离会话、全部 mock） | **48 PASS / 0 FAIL / 2 INFO**（最终构建 `index-DKiRpPfZ.js` 上重跑） |
| QA 独立单测（`qa/ai-fallback.qa.test.ts`） | **71 / 71 PASS**（去重细化后补 2 例间距边界） |
| 工程单测 `npm test`（`npx vitest run`） | **201 / 201 PASS**（12 文件；含 `ai.test.ts` 46 例、`aiSettings.test.ts` 12 例、`export.test.ts` 4 例） |
| QA 单测总计（`qa/regress.mjs` 步骤 1） | **176 / 176 PASS**（engine 22 + rules 7 + regulatory-v12 76 + ai-fallback 71） |
| P1 取消审核竞态复现（regress 步骤 2） | A 0/4、B 0/3 卡死，报错 0 |
| 端到端全量 `qa/verify.mjs`（regress 步骤 3） | **170 PASS / 0 FAIL / 6 INFO**，pageerror 0、console error 0、外部请求 0（153s） |
| `node qa/regress.mjs` | **PASS**（dist 新鲜度守卫通过：dist 00:23:00 ≥ src 00:22:17） |
| AI mock 请求数 / 外部请求 | 26 次 `api.deepseek.com` 请求全部被 mock 拦截；**externalRequests = 0** |
| pageerror / 非预期 console error | 0 / 0（7 条均为浏览器对 401/402/429/500/abort 的预期资源日志，已单列，不计缺陷） |
| 遗留缺陷 | **无**（P0/P1/P2 均为 0；P3 观察 5 条见第 6 节，均非缺陷） |

---

## 2. 验证资产

| 文件 | 说明 |
| --- | --- |
| `qa/verify-ai.mjs`（新增） | 独立 Playwright E2E：自建会话工厂、canvas 动态造图、全量 mock；7 个隔离会话（S1/S2/S2b/S3/S3b/S4/S5）；产物 `qa/verify-ai-result.json`、`qa/logs/verify-ai.log` |
| `qa/ai-fallback.qa.test.ts`（新增） | QA 独立单测 71 例：请求体/响应解析/box 换算/触发优先级/去重（含间距边界）/错误映射/注入 fetch 的请求层/设置归一化与 local·session 存储/判定与导出；已自动纳入 `qa/regress.mjs` 的 vitest 步骤（105 → 176 例） |
| `qa/shots/40-*.png ~ 49-*.png`（含 `46b-*`） | 11 张本次运行生成的证据截图（默认态、弹窗 1440/1280、AI 疑似命中、always 通过图疑似、未就绪弹窗、OCR 失败兜底、OCR 失败+AI 不可读、401 错误、XSS 文本、取消后恢复） |
| `qa/downloads/ai-*` | 导出证据：`ai-qa-report.json`、`ai-qa-overview.csv`、`ai-qa-hits.csv`、`ai-qa-report.xlsx`、`ai-qa-report-always.json`、`ai-qa-lowconf.json`、`ai-qa-empty.json`、`ai-s1-nokey.json`、`ai-s5-cancel-round{1,2,3}.json`、`ai-qa-ocrfailed-unreadable.json`、`ai-qa-ocrfailed-clear.json` |
| 说明 | `qa/shots/40-ai-fallback-suspected.png`、`41-ai-401-error.png`、`42-ai-manual-review.png`（00:26）为工程师自测时另一脚本的产物，非 QA 本次证据，未纳入统计 |

---

## 3. 用例清单与结果

### S1 默认态 · 配置与持久化（会话 1，全新 context，无任何预置存储）

| ID | 断言 | 结果 |
| --- | --- | --- |
| A1 | 顶栏「AI 兜底 未开启」无 on 态；隐私徽标原文「本地处理 · 图片不上传」且无 `ai-on` | PASS |
| A2 | 默认关闭审核 2 张图（无文字 + 违规）：`api.deepseek.com` 请求 **0**；真实 OCR 仍完成（无文字→通过，违规→违规） | PASS |
| A3 | 未开启时 AI Tab「AI 兜底未开启」+「配置 AI 兜底」，不渲染手动复核按钮 | PASS |
| A4 | 弹窗标题/说明齐全；无 Key 时测试按钮禁用；勾选启用 + 空 Key 保存 → 行内「启用 AI 兜底需要填写 API Key」，弹窗不关、不落盘 | PASS |
| A5 | mock `/models` 200 →「连接成功：返回 2 个模型 · 当前模型 deepseek-flash 可用」；保存后顶栏「已开启」+ on、徽标 `privacy-badge ai-on`「本地 OCR · 触发兜底的图片将发送至 DeepSeek」；`tushan.ai.v1` 无 `apiKey` 字段、key 在 `tushan.ai.key.v1` | PASS |
| A6 | 刷新后仍「已开启」、Key 从 localStorage 恢复；Key 输入默认 `password`、可切换明文 | PASS |
| A7 | 弹窗 1440×900 与 1280×800：不超出视口、无横向滚动、保存按钮可见（截图 41/42，目检无截断/重叠） | PASS |
| A8 | 测试连接 401 → 错误态「AI 服务鉴权失败（401）：API Key 无效或已过期，请在 AI 设置中检查」 | PASS |
| A9 | Base URL 填 `ftp://bad-host` 保存 → 行内「Base URL 需以 http:// 或 https:// 开头…」，弹窗不关 | PASS |
| A10 | 取消「记住 Key」保存：Key 仅 `sessionStorage`，`localStorage` 旧 key 清除，`tushan.ai.v1.rememberKey=false` 且不含 apiKey | PASS |
| A11 | 重新打开弹窗可恢复 session 中的 Key；重新勾选记住并保存后 session 副本清除、Key 回到 localStorage | PASS |
| A12 | 「待配置 Key」（enabled=true 无 Key，同 context 新标签页模拟 session 丢失）：顶栏「待配置 Key」、徽标仍 ai-on；审核无文字图 **0 请求**；JSON `ai:{status:'skipped', trigger:'no-text', reason:'未配置 API Key'}` | PASS |
| A13 | S1 无 pageerror、无非预期 console error | PASS |

### S2 触发条件 · 命中展示 · 导出 · 去重 · 压缩（会话 2，预置 `tushan.ai.v1` + key）

| ID | 断言 | 结果 |
| --- | --- | --- |
| B1 | 预置存储加载：顶栏「已开启」+ 徽标 ai-on | PASS |
| B2 | 3 张图（无文字/违规/通过）默认兜底：**仅无文字图发起 1 次 AI 请求**；违规图仍违规、通过图仍通过 | PASS |
| B3 | 请求契约：`POST https://api.deepseek.com/chat/completions`、`Authorization: Bearer sk-test-qa`、`model=deepseek-flash`、`temperature=0`、`max_tokens=2048`、`response_format.json_object`、system 含 `json`/`严禁`、user 含 `转写` + `image_url`（`data:image/jpeg;base64,…`、`detail=original`） | PASS |
| B4 | 无文字图 AI 命中：状态**疑似**（非违规）、徽标/最终结论「疑似」、`2 处 AI 补识疑似命中`；卡片 `origin-ai` +「疑似（AI 补识）」+「AI 补识」+「位置由 AI 估算」；命中框 title `[AI补识] ` 且 class `suspected`（非 definite）；预览副标题含「AI 补识」 | PASS |
| B5 | AI Tab：`已补识 · deepseek-flash · 1 行`、可读性「部分可读」、触发「未识别到文字」、说明「底部促销条」、原文 + `置信度 88` + 像素位置 | PASS |
| B6 | AI 永不升级：同批通过图仍通过、违规图仍违规且无 AI 卡片 | PASS |
| B7 | JSON：`items[].ai`（status/trigger/model/quotes）、AI 命中 `origin='ai'`、`originLabel` 含「AI 补识」、`definite=false`、`certaintyLabel='疑似（AI 补识）'`；OCR 命中 `origin='ocr'`、`definite=true`；`summary.aiAssisted=1 / aiFailed=0 / aiHits=2` | PASS |
| B8 | CSV 总览 **17 列**（末列「AI 补识」）：AI 图「已补识（1 行）」、命中摘要带 `[AI补识] ` 前缀；OCR 图该列为空。命中明细 **25 列**（末列「命中来源」）：AI 行「AI 补识（位置为 AI 估算）」+「疑似（AI 补识）」，OCR 行「OCR」+「确定」 | PASS |
| B9 | XLSX：审核总览 17 列、命中明细 25 列、规则库仍 10 列（第 7 列「豁免短语」）；报告信息「AI 补识图片数 / AI 补识失败 / AI 补识命中」= 1 / 0 / 2 | PASS |
| B10 | 勾选「对所有图片调用」保存（`always=true`）后全量重审 4 张：**4 次 AI 请求**（= 图片数） | PASS |
| B11 | 去重：AI 返回与 OCR 相同文本/位置的 quote → 同一规则词卡片仅 1 张（`termCounts` 均为 1），不出现与 OCR 引用文本相同的 `origin-ai` 卡片；违规图仍违规 | PASS |
| B12 | AI 永不升级：OCR 通过图 + AI 命中 → **疑似**（非违规），卡片全部 `origin-ai` +「疑似（AI 补识）」；AI Tab「触发：全部图片复核」 | PASS |
| B13 | 请求图片均为 `data:image/jpeg;base64,` 且最长边 ≤1280；1600×1200 大图等比缩为 **1280×960**（4 个请求尺寸 800×800×3 + 1280×960） | PASS |
| B14 | always 后导出：通过图 `finalConclusion=suspected`、`trigger=always`、hits 全为 `origin=ai/definite=false`；违规图仍 `violation`；4 张 `ai.status=ok`；`summary.aiAssisted=4 / aiFailed=0` | PASS |
| B15 | 关闭 AI 并清空 Key：顶栏「未开启」、徽标回本地处理；AI Tab「AI 兜底未开启」+「配置 AI 兜底」；点击打开弹窗且 **0 请求** | PASS |
| B16 | S2 无 pageerror、无非预期 console error | PASS |
| B10-pre / B15-note | INFO（见第 5 节观察） | INFO |

### S2b 低置信度触发（实测，不硬凑）

| ID | 断言 | 结果 |
| --- | --- | --- |
| C1 | 极小浅灰文字图（9px `#e8e8e8`）→ OCR 读出文字但页面置信度 **12** → 触发 `low-confidence`：1 次 AI 请求、图片「疑似」、JSON `ai.trigger='low-confidence'` | PASS |
| C2 | 无 pageerror、无非预期 console error | PASS |

### S3 OCR 失败 → `ocr-failed` 兜底（会话 3，`**/*.traineddata*` 404 制造 OCR 失败）

| ID | 断言 | 结果 |
| --- | --- | --- |
| D1 | OCR 失败 + AI 成功：**1 次 AI 请求**；图片「疑似」（**非**「识别失败」也**非**「违规」）；命中卡片 `origin-ai` +「疑似（AI 补识）」；命中框 `[AI补识]` + suspected；AI Tab「已补识 · 触发：OCR 失败」；OCR Tab「OCR 未识别成功，以下为 AI 补识文本 · 1 行」+ 原文 + 转写说明 | PASS（修复后） |
| D2 | OCR 失败 + AI 500：图片「识别失败」，错误同时含 OCR 原因与「AI 补识失败：AI 服务暂时不可用（500）」；AI Tab「AI 补识失败 + 触发原因：OCR 失败」 | PASS |
| D3 | 无 pageerror、无非预期 console error | PASS |

### S3b OCR 失败 + AI 成功但 0 行（新增行为 A 验证，会话 3b，`**/*.traineddata*` 404）

| ID | 断言 | 结果 |
| --- | --- | --- |
| D4 | AI 返回 `readable='unreadable'` 且 `lines: []` → **不落「通过」**：图片「识别失败」（`status-failed`）、徽标「识别失败」、说明 = `OCR 引擎初始化超时（30 秒），请检查本地 OCR 资源或刷新重试；AI 补识未能读出图片文字，请人工复核`；0 张命中卡片；AI Tab「已补识 · 0 行 · 可读性：不可读 · 触发：OCR 失败 · AI 未识别到文字」且无「AI 补识失败」；JSON `status=failed`、`finalConclusion=failed`、`ai.status=ok`、`ai.readable=unreadable`、`matches=[]`、`summary.aiFailed=0`（截图 `46b-ai-ocr-failed-unreadable.png`） | PASS |
| D5 | 同一张图重审，AI 返回 `readable='clear'` 且 `lines: []` → 视为「已读出文字但无规则命中」：图片「通过」（`status-passed`）、徽标「通过」、说明「未命中任何违禁词 / 违禁话术」且不再含 AI 失败提示；0 张命中卡片；JSON `status=passed`、`finalConclusion=passed`、`error=null`、`ai.status=ok`、`ai.readable=clear`、`matches=[]` | PASS |
| D6 | S3b 无 pageerror、无非预期 console error（tessdata 404 资源日志单列） | PASS |

### S4 错误路径 · 手动复核 · 注入健壮性（会话 4）

| ID | 断言 | 结果 |
| --- | --- | --- |
| E1 | 违规图 + 通过图默认兜底：**0 次 AI 请求** | PASS |
| E2 | 未触发图片 AI Tab「本图未触发 AI 补识」+「AI 复核此图」 | PASS |
| E3 | 错误路径逐一（手动复核，共 7 次请求）：401「鉴权失败（401）」、402「余额不足（402）」、429「限流（429）」、500「暂时不可用（500）」、网络失败「无法连接 AI 服务」、200 非 JSON「AI 返回内容无法解析为 JSON」、`content_filter`「AI 拒绝了本次识别…」；每条均含「触发原因：手动触发」，本地 OCR 命中保留（2 条确定命中、仍违规、无 AI 命中） | PASS |
| E4 | 错误后重试成功（AI 返回「顶级面料 国家级」）：OCR 2 条仍「确定」、图片保持「违规」；AI 补充 2 条 `origin-ai`「疑似（AI 补识）」+「位置由 AI 估算」 | PASS |
| E5 | 200 但 `lines: []` → 成功 0 行：AI Tab「已补识 · 0 行」+「AI 未识别到文字」，不报错；OCR 命中与违规判定不变；JSON `ai.status=ok, quotes=[]` | PASS |
| E6 | 手动「AI 复核此图」：通过图 → 疑似（非违规），卡片全为 AI 补识；请求 +1；AI Tab「触发：手动触发」 | PASS |
| E7 | XSS/注入：`<img src=x onerror=…>`、`<script>…</script> </script>`、5000 字长文、emoji、`<b>note</b>` → `window.__xss` 未定义、无弹窗、引文容器内 0 个 `img`/`script` 节点、文本原样（36/41/6/500/5 字符，长文截断到 500）、note 以 `&lt;b&gt;` 纯文本渲染 | PASS |
| E8 | 异常 box：字符串 box / 零面积 box → 「未定位」×2 且不画框；越界 box clamp 为 `x0 y80 w800 h720`；置信度 120→100；`stylized` → 「艺术字」；即便出现命中也为 `[AI补识]` + `suspected` +「疑似（AI 补识）」（非违规） | PASS |
| E9 | 无 pageerror、无非预期 console error | PASS |

### S5 取消竞态（会话 5，`always` + mock 路由延迟 6s，AI 在途时取消审核，3 轮）

| ID | 断言 | 结果 |
| --- | --- | --- |
| F1 | 每轮：确认 AI 请求已发出（在途）→ 点「取消审核」→ 顶栏 **40–57ms** 恢复「开始审核」（阈值 1500ms），不卡死、可再次开始审核；`ai.status='cancelled'`（trigger `always`）、`item.status` 保留 OCR 结果（违规）、`summary.aiFailed=0`、无 `failed`/`processing` 残留 | PASS（3/3 轮） |
| F2 | 取消期间无 pageerror、无非预期 console error（abort 资源日志单列 0 条） | PASS |

---

## 4. 发现的问题

### P1-1（已修复并回归通过）：OCR 失败 → AI 兜底成功时，AI 命中被当成「确定命中」，图片被误升级为「违规」

- **发现轮次**：首轮独立验证（构建 `index-DqEmlWN9.js`，用例 `D1`）
- **严重级别**：P1（直接违反「AI 命中一律疑似、绝不升级为违规」核心契约，且导出会把 AI 命中标成 OCR 确定命中）
- **复现步骤**：
  1. AI 已开启并配置 Key；
  2. `page.route('**/*.traineddata*', 404)` 使 OCR 失败；
  3. 上传含「全网最低价 / 限时特惠」的图，mock `/chat/completions` 返回 `lines:[{text:'全网最低价 限时特惠', box:[100,700,900,800], confidence:88}]`；
  4. 点「开始审核」→ OCR 失败 → AI 兜底成功。
- **实际**：队列项 `status-violation`、徽标「违规」、`2 处命中 · 确定 2 处`、命中卡片「确定」且无 `origin-ai`、预览框 `definite` 实线且 title 无 `[AI补识]`；导出 `hits[].origin='ocr'`、`originLabel='OCR'`、`definite=true`、`summary.aiHits=0`。
- **根因**：`src/App.tsx` OCR 失败路径 AI 成功分支直接 `matches: aiHits, status: deriveStatus(aiHits)`，未经过 `mergeHits`；`matchAiQuotes` 当时不写 `origin`，`hitIsDefinite` 对无 origin 的 exact 命中返回 true → `violation`。OCR 成功路径与手动复核路径都走了 `mergeHits`，只有这一条漏标。
- **证据**：首轮 `qa/verify-ai-result.json` 的 `D1`；首轮截图 `46-ai-ocr-failed.png`（当时显示违规/确定）；`qa/logs/verify-ai.log` 首轮记录。
- **修复（工程师，`src/App.tsx` + `src/lib/ai.ts`）**：
  - `matchAiQuotes` 返回前统一 `map(hit => ({ ...hit, origin: 'ai' }))`；
  - OCR 失败路径改为 `mergeHits([], aiHits)` 并 `deriveStatus(merged)`；
  - 同时采纳 QA 的 P3 观察：OCR 失败 + AI `readable='unreadable'` 且无命中 → 不再判「通过」，改为 `failed` 并保留「OCR 失败原因；AI 补识未能读出图片文字，请人工复核」；
  - `mergeHits` 去重细化：同规则同文本时还要求「位置在同一处（框相交/相邻）或 AI 无有效框」才丢弃；同文本但在明显不同位置 → 作为补充命中保留。
- **回归**：最终构建 `index-DKiRpPfZ.js` 上 `D1` PASS（疑似、卡片「疑似（AI 补识）」、`[AI补识]` 框、导出 `origin=ai`/`definite=false`/`summary.aiHits=2`）；`B11` 去重仍 PASS；QA 单测按新去重语义更新后 71/71 PASS；`node qa/verify-ai.mjs` 48 PASS / 0 FAIL；全量 `node qa/regress.mjs` PASS。
- **闭环状态**：发现（首轮 D1 FAIL）→ 定位根因（OCR 失败路径未走 `mergeHits`）→ 工程师修复（`matchAiQuotes` 统一打 `origin` + `mergeHits([], aiHits)`）→ QA 在最终构建上复验通过（D1 及全量 48 项）。**已关闭**。

### 无其他 P0 / P1 / P2 缺陷

首轮另外 7 项 FAIL 经定位均为 QA 脚本自身问题（非产品缺陷），已修正后复跑通过：
1. 「开始审核」优先只审「待审核/失败」项 → 新上传图片后点它只审新图，改为先单独审核新图、再全量重审验证 `always`；
2. 命中明细/AI 操作按钮只在对应 Tab 渲染 → 点击前先切 Tab；
3. 低置信度/去重断言依赖真实 OCR 文本（OCR 把「全网最低价」读成「全网最低」）→ 改为按规则词计数与条件化断言；
4. 错误重试用例的 mock 文案与 OCR 命中重复被去重 → 改用不同规则文本验证「OCR 命中 + AI 补充命中并存」。

另：补充新增行为 A 的用例（D4）首跑 FAIL 亦为 QA 断言问题——把 OCR 失败文案写死为「OCR 识别失败」，而 tessdata 404 下实际文案是「OCR 引擎初始化超时（30 秒），请检查本地 OCR 资源或刷新重试」；改为断言「以 `OCR ` 开头 + 以 `；AI 补识未能读出图片文字，请人工复核` 结尾」后 D4 PASS，非产品缺陷。

---

## 5. 工程师新增行为（规格外）的验证结论

### 行为 A：OCR 失败 + AI 成功但 0 行时区分 `readable`

| 场景 | 期望（工程师设计） | 实测 | 结论 |
| --- | --- | --- | --- |
| `readable='unreadable'` 且 0 命中 | `status='failed'`、`error='${OCR 失败原因}；AI 补识未能读出图片文字，请人工复核'`、`ai.status='ok'`、`matches=[]` | D4 完全一致（`status-failed`、徽标「识别失败」、说明含 OCR 失败原因 + 人工复核提示、`finalConclusion=failed`、`matches=[]`、`summary.aiFailed=0`） | **通过，设计合理** |
| `readable='clear'/'partial'` 且 0 命中 | 视为「已读出文字、无规则命中」→ `passed`、清空 `error` | D5 完全一致（`status-passed`、徽标「通过」、说明「未命中任何违禁词 / 违禁话术」、`error=null`、`finalConclusion=passed`） | **通过，设计合理** |

**QA 评价**：该行为是必要的安全兜底——OCR 失败后 AI 又明确说「图不可读」时，若落「通过」会让一张根本没读出来的图被当成合规放行（正是我在首轮提的 P3 观察）。区分 `unreadable` 与 `clear/partial` 后：真正读出文字且无命中的图仍可通过（不制造假阳性失败），不可读图交人工复核（不制造假阴性通过），语义自洽，且 `ai.status` 仍为 `ok`（AI 调用本身成功，不计入 `aiFailed`）。**建议保留**。
- 附带说明（非缺陷，见第 6 节第 5 条）：该 `unreadable + 0 命中` 的图在 `summary.aiAssisted` / XLSX「AI 补识图片数」中按 `ai.status==='ok'` 计为 1 张 AI 补识，虽未读出任何文字；属统计口径细节，不影响判定与导出可用性。

### 行为 B：`mergeHits` 去重语义细化（`src/lib/ai.ts` `isDuplicateOfOcrHit`）

| 场景 | 期望 | 实测（QA 单测 `qa/ai-fallback.qa.test.ts` + E2E `B11`） | 结论 |
| --- | --- | --- | --- |
| 同规则 + 同归一化文本 + 位置同一处（框相交） | 丢弃 AI 重复命中，保留 OCR 命中 | 1 条、`origin` 为 undefined | 通过 |
| 同规则 + 同文本 + 框不相交但间距 ≤ 较小框一半（横向 10px / 纵向 30px） | 仍视为同一处（容忍 AI 估算偏移）→ 丢弃 | 1 条 | 通过（新增 2 例边界单测） |
| 同规则 + 同文本 + AI 未给出有效框（w/h=0） | 视为重复 → 丢弃 | 1 条 | 通过 |
| 同规则 + 同文本 + 位置明显不同（间距 300px / 700px） | **保留**为「AI 在另一处发现同一文本」的补充命中，`origin='ai'` | 2 条、第 2 条 `origin='ai'` | 通过 |
| 同规则 + 文本不同 + 框交叠比 > 0.5 | 视为同一处重复（如 OCR 少读一个字）→ 丢弃 | 1 条 | 通过 |
| 同规则 + 文本不同 + 不交叠 | 保留两条 | 2 条 | 通过 |
| 框交叠但无共同规则 | 不视为重复 | 2 条 | 通过 |
| E2E 真实路径（`B11`，OCR 与 AI 返回同词同位置） | 同一规则词卡片仅 1 张、无与 OCR 引用文本相同的 `origin-ai` 卡片、违规图仍违规 | `termCounts` 全为 1，`badge=违规` | 通过 |

**QA 评价**：细化后的语义合理——既避免了「AI 把同一处文字估偏几个像素 → 报两条重复命中」的噪声，又不会把「AI 在图片另一处也发现了相同违禁词」漏掉（该信息对人工复核有价值，且仍为疑似、不升级）。未观察到重复命中噪声或漏报；`B11` 与 `E4`（OCR 命中 + AI 补充命中并存）在新语义下均 PASS。

---

## 6. 观察与建议（非缺陷）

1. **未就绪时「AI 复核此图」按钮不渲染**：AI Tab 在 `!isAiReady` 时显示「AI 兜底未开启」+「配置 AI 兜底」按钮（点击直接打开弹窗、零请求），因此 `handleAiReview` 的「未就绪 → toast + 打开弹窗」分支在常规路径不可达。与任务书描述「未配置 Key 时点它 → 弹窗 + toast」略有差异，但功能等价（都不会发请求），无需修改。
2. **AI 文本归一化流会跨行拼接**：`buildAiOcr` 把每行作为独立 line，但 `matchOcr` 的归一化文本流会拼接全部行，E8 中 `<img src=x onerror="window.__xss=1">` 与 `<script>window.__xss=2</script>` 两行被拼成 `…windowxss1scriptwindowxss2…`，触发联系方式正则 `(微信|vx|wx|v信)[a-z0-9]{5,}`（`wx` + `xss1script…`）。命中仍是 AI 疑似、未造成违规升级；属匹配器归一化流既有行为（OCR 文本同样存在），仅提示：AI 转写文本里英文/符号噪声可能带来跨行误命中，命中一律疑似正好兜住该风险。
3. **浏览器控制台预期日志**：mock 返回 401/402/429/500 或 abort 时，Chrome 会打印 `Failed to load resource: the server responded with a status of 401 (Unauthorized)` 等（共 7 条），属浏览器网络层日志，已按 `/Failed to load resource/i` 单列，不计产品缺陷；真实 `pageerror` 为 0。
4. **测试连接 200 但模型不在列表**：弹窗会提示「当前模型 X 不在返回列表中（可用模型：…）」，仍视为连接成功（不阻断保存）——合理。
5. **`summary.aiAssisted` / XLSX「AI 补识图片数」按 `ai.status==='ok'` 计数**：因此 OCR 失败 + AI 返回 `unreadable` 且 0 行的图（D4）也计入「AI 补识图片数 = 1」，尽管它没读出任何文字（同时该图计入「识别失败 = 1」）。统计口径细节，不影响判定/导出可用性，仅记录；若希望更严格，可在 `computeReviewSummary` 里对 `ai.status==='ok' && (ai.quotes?.length ?? 0) === 0` 细分，属可选优化。

---

## 7. 未覆盖 / 局限

- **未真实调用 DeepSeek 线上 API**：按任务要求全部 mock（无真实 Key）；线上模型对中文电商图的实际转写质量、时延、`deepseek-flash` 是否可用、真实错误体格式、以及部署域名的 CORS 放行均未实测，上线前需用真实 Key 做一次冒烟。
- **60s 请求超时**：仅由 QA 单测 `requestAiVision`（注入 fetch，`timeoutMs:30`）与超时常量断言覆盖；E2E 未真实等待 60s（时间成本过高），15s 测试连接超时同理。
- **取消竞态**：仅覆盖「AI 在途（mock 延迟 6s）」3 轮；未覆盖「手动 AI 复核进行中移除图片/清空队列」的 abort 路径（源码已走 `abortManualAi`，未做 E2E）。
- **真实图片压缩体积**：验证了尺寸 ≤1280 与 JPEG 前缀/1280×960；32MiB 上限分支仅单测逻辑（`encodeImageForAi` 依赖 canvas，未在 E2E 构造超大图）。
- **并发 2 通道 + AI**：E2E 均为默认并发 1；并发 2 下 AI 请求顺序/取消未单独验证。

---

## 8. 回归结论（最终构建 `index-DKiRpPfZ.js`，00:23 构建）

```
npx vitest run                 → 12 files, 201 passed (201)   [ai.test.ts 46 / aiSettings 12 / export 4]
node qa/verify-ai.mjs          → 48 PASS / 0 FAIL / 2 INFO · mock AI 26 次（全部拦截）· 外部请求 0 · pageerror 0
                                 · console error 7（均为预期 4xx/abort 资源日志）
node qa/regress.mjs            → PASS
  0) dist 新鲜度               → ok (dist 00:23:00 ≥ src 00:22:17)
  1) QA 独立单测 (vitest)       → 176 passed (176)
  2) P1 取消竞态复现            → A 0/4 卡死 · B 0/3 卡死 · 报错 0
  3) 端到端全量 verify.mjs      → PASS 170 / FAIL 0 / INFO 6 · pageerror 0 · console error 0 · 外部请求 0 · 153s
```

**结论：v13「DeepSeek AI 识图兜底」在 mock 契约层面验证通过；P1-1 已修复并在最终构建上完成复验闭环，新增行为 A（OCR 失败 + AI 0 行的 readable 区分）与行为 B（去重细化）经验证均合理且无副作用；无遗留缺陷，建议合并/发布，并在有真实 DeepSeek Key 时补一次线上冒烟。**
