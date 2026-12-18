# v15 独立 QA 验证报告：AI 发现问题一键沉淀为规则（下次 OCR 直接识别）

- 验证人：QA（Edward）
- 验证时间：2026-12-18 10:50 – 11:18（+0800）
- 被测产物：`dist/` 最终构建
  - `dist/assets/index-LOsHZA9_.js`（971,017 bytes，2026-12-18 10:48:52 +0800，sha256 `62ab054c61c0bf2eba1d2d29348df86b3d090553a83626233bf3138ee46e7fdc`）
  - `dist/assets/index-Et2CVUKQ.css`（48,753 bytes，2026-12-18 10:48:52 +0800，sha256 `99b0107fd51db99df217e267207e31abe5e8130c2dffd23db0eecd15b59979ab`）
  - 新鲜度：`src/` 最新修改 10:46:45（`src/components/DetailPanel.tsx`；`App.tsx` 10:46:39、`AiRuleDialog.tsx` 10:45:54、`ruleSuggestion.ts` 10:45:33、`ai.ts` 10:12:27）< dist 10:48:52 → **dist 为最新 src 构建**（`qa/regress.mjs` 第 0 步 ok=true）
- 预览服务：`http://127.0.0.1:4173/`（常驻 `vite preview`，验证前后均 200）
- 原则：全部 mock / stub，**零真实出网**（`**/chat/completions`、`**/models` 由 `page.route` 拦截返回合成 JSON，`https://api.deepseek.com/**` 兜底 `abort`）；未使用、未打印任何真实 API Key（仅 `sk-test-qa-rulesink` 占位）
- 被测源码（只读核实，未改动）：`src/lib/ruleSuggestion.ts`、`src/components/AiRuleDialog.tsx`、`src/components/DetailPanel.tsx`、`src/App.tsx`（`handleSinkFinding` / `handleSinkHit` / `handleConfirmRuleDraft` / 粘贴守卫 / 方向键守卫 / 导出）、`src/lib/ai.ts`（`matchAiFindings` / `mergeAiResults` / `absorbDirectHit`）、`src/lib/matcher.ts`

---

## 1. 结论

**PASS — 建议发布。** v15 需求「AI 复核发现问题后一键沉淀为规则，下次 OCR 直接识别、无需 AI 识图」的端到端闭环已独立验证通过；未发现 P0 / P1 / P2 源码缺陷。共记录 7 条 P3 观察项（均为边界语义 / 健壮性 / 可选优化，不阻塞发布，见第 6 节）。

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 规则沉淀 E2E（QA 独立新建） | `node qa/verify-rule-sink.mjs` | **28 PASS / 0 FAIL / 4 INFO**（exit 0） |
| 工程单测 | `npx vitest run` | **335 passed**（14 files；`ruleSuggestion.test.ts` 63 例含在内） |
| QA 独立单测（新增 `rule-sink` 134 例） | `npx vitest run --config qa/vitest.qa.config.ts` | **437 passed**（6 files：ai-fallback 159 / rule-sink 134 / regulatory-v12 76 / paste 39 / engine 22 / rules 7） |
| 全量回归（dist 新鲜度 + QA 单测 + 取消竞态复现 + 工程师 `verify.mjs`） | `node qa/regress.mjs` | **PASS**（dist ok；vitest 437；repro A 0/4 · B 0/3 卡死；`qa/verify.mjs` **188 PASS / 0 FAIL / 6 INFO**，185s） |

网络与稳定性（`qa/verify-rule-sink.mjs`）：拦截 mock AI 请求 **7** 次（A 组 2 + B 组 5）、外部请求 **0**、pageerror **0**、console error **0**。

**需求原话对照**

| 需求表述 | 验证证据 | 结论 |
| --- | --- | --- |
| AI 复核发现问题后「一键沉淀为规则」 | A2（AI 页签 finding 按钮 `ai-finding-sink-0`）、A3（命中卡片按钮 → 弹窗预填）、A4（确认落库 141→142） | PASS |
| 沉淀后的规则「下次 OCR 直接识别、无需 AI 识图」 | A8（关闭 AI 后新图 0 次 AI 请求、本地 OCR 直接命中 → 违规）、A9（刷新后仍生效、0 次 AI 请求） | PASS |
| 规则可在规则库中看到并管理 | A6（搜索到新规则：词 / 类别 / 级别 / 方式 / 来源「自建」/ 说明 / 启用）、B3（两条独立自建规则互不覆盖）、B13（刷新后 143 条、别名与自建规则持久化） | PASS |
| 沉淀的规则进入审核报告导出 | A7（JSON `ruleLibrary.total=142` 含新规则 `source custom / enabled true / description 含 AI 依据`；`items[0].status=violation`） | PASS |
| 已有相似规则时「补充为别名」而不是重复建规则 | A5（重复沉淀 → unchanged 文案）、B2（编辑后按编辑落库）、B4（默认补充模式 + 可切新建）、B5b / B6（追加别名 + 说明依据，总数不变） | PASS |
| 已禁用规则的发现也能沉淀并自动启用 | B5a（禁用 `builtin-13` → finding 回落虚拟规则卡片）、B5b（确认后 builtin-13 启用 + 别名追加 + 当前图命中 → 违规） | PASS |
| 灰度提醒不生成规则 | A2（灰度 finding 显示「灰度提醒不生成规则」，无按钮）、B1a（2 非灰度有按钮 + 第 3 项灰度无按钮） | PASS |
| 沉淀后当前图立即复验 | A4（疑似 → 违规，吸收 ai-direct，保留 AI 理由 / 建议）、B1b（未命中 toast + 状态不变）、B2（未命中）、B5b / B6（命中） | PASS |
| 不误伤既有交互（粘贴 / 键盘 / 布局） | B9（弹窗打开时粘贴不新增队列且不劫持输入、方向键不切图、关闭后恢复）、B10（命中卡片 Enter / Space 可选，切图清空高亮）、B12（1440×900 与 1280×800 不溢出、确认按钮在视口内） | PASS |

---

## 2. 核心闭环（会话 A：`qa/verify-rule-sink.mjs` A1–A10）

| 用例 | 验证点 | 结果 |
| --- | --- | --- |
| A1 | AI 已开启（非 always）上传自造文案图：OCR 通过（passed）、0 命中、**0 次 AI 请求**、规则库 141/141 | PASS |
| A2 | 手动「AI 复核此图」：通过 → 疑似；AI 页签 2 项 finding，仅非灰度有「沉淀为规则」；命中卡片 1 张 `origin-ai-direct`，底部「沉淀为规则」 | PASS |
| A3 | 点命中卡片按钮 → 弹窗新建模式：term=AI 原文、mode=word、category=极限夸大、severity=high、说明以「依据【AI 识图补充 · 红线 · 法律强制要求】绝对化用语：」开头、确认按钮「加入规则库」、无目标选择；**取消后不落盘**（仍 141 条、仍疑似） | PASS |
| A4 | 确认沉淀：141 → 142（id `rule-` 前缀 / `source custom` / `enabled` / 类别 / 级别 / 说明含 AI 依据）、写入 `tushan.rules.v1`；当前图用已有 OCR 复验：新 OCR 命中**吸收 ai-direct** → 违规、卡片来源 OCR（确定）、保留 AI 判定理由与改写建议、沉淀按钮消失；toast「已加入规则库「…」；当前图片 OCR 文本已命中 +1 处，判定更新为「违规」」 | PASS |
| A5 | 重复沉淀同一 finding：弹窗识别为「补充到现有规则」（默认补充模式、按钮「补充到规则库」）→ 确认后 unchanged：「规则库已包含该表述（「…」），无需重复添加」、规则仍 142 条不重复、图片仍违规 | PASS |
| A6 | 规则库弹窗搜索新词：仅 1 行，词 / 类别 极限夸大 / 级别 高 / 方式 精确词 / 来源「自建」（`.source-tag.custom`）/ 说明以「依据【AI 识图补充」开头 / 开关启用 | PASS |
| A7 | 导出 JSON 完整报告：`ruleLibrary.total=142`、rules 含新规则（custom / enabled / description 含 AI 依据）、`items[0].status=violation` | PASS |
| A8 | 关闭 AI 开关后再审同文案新图：**0 次 AI 请求**，本地 OCR 直接命中新规则 → 违规、卡片确定命中（无 AI 来源标记）、无沉淀按钮 | PASS |
| A9 | 刷新页面后：规则库仍 142 条（新规则持久化）；AI 仍未开启；再审同文案新图 → 0 次 AI 请求、OCR 直接命中违规 | PASS |
| A10 | A 会话全程无 pageerror / 真实 console 错误 | PASS |

## 3. 边界与对抗场景（会话 B：B1–B14 + G1–G2）

| 用例 | 验证点 | 结果 |
| --- | --- | --- |
| B1a | OCR 通过（「纯棉T恤…」）→ AI 返回 2 条非灰度 + 1 条灰度 finding（quote 均为 OCR **未读出**的表述）：状态疑似、2 张 ai-direct 卡片、AI 页签 2 个沉淀按钮、第 3 项灰度无按钮 | PASS |
| B1b | 沉淀 OCR 未读出的表述（「手工缝制」）：规则入库（142，category 虚假承诺 / severity high）；toast「已加入规则库「手工缝制」；当前图片 OCR 文本未命中该表述（可能未读出或读法不同），后续 OCR 读到相同表述时会自动命中」；图片仍疑似、2 张 ai-direct 卡片保留 | PASS |
| B2 | 点第 2 张命中卡片的沉淀按钮：**不触发卡片选中**（activeHit 0→0，`stopPropagation` 生效）；弹窗预填 term=匠心工艺 / 极限夸大 / medium；改为 别名「匠人精神|匠心打造」/ 类别 医疗功效 / 级别 low / 方式 phrase / 手工说明 → 落库**按用户编辑生效**（aliases 拆分为 2 条、severity low、mode phrase、description 手工说明）；toast 未命中提示；仍疑似 | PASS |
| B3 | 连续沉淀两条 finding → 两条独立自定义规则（手工缝制 / 匠心工艺），id 不同、互不覆盖，141 → 143 | PASS |
| B4 | 弹窗交互与校验：命中现有规则默认补充模式；切「新建一条独立规则」显示完整表单；空 term →「请填写规则词 / 话术」不关窗；非法正则 `[` →「正则表达式无效，请检查语法」；嵌套量词 `(a+)+` → 含「回溯风险」；期间规则数不变（143）；切回补充模式恢复预填并清空报错；取消不落盘 | PASS |
| B5-ocr | INFO：Tesseract 对自造图「抢疯了」误读为「抢病了」；用例改用 OCR 实际读出文本作为 finding.quote | INFO |
| B5a | 先停用内置规则 `builtin-13`「疯抢」（启用 142/143 → 141/143）；该图本地 OCR 通过；AI finding `ruleIds=[builtin-13]`（已禁用）→ 命中**回落为虚拟规则卡片**（按钮「沉淀为规则」） | PASS |
| B5b | 已禁用规则的 finding 沉淀：弹窗默认「补充到现有规则「疯抢」」并提示「已禁用」；确认后总数不变（143）、builtin-13 **被启用**、aliases 追加、说明追加 AI 依据；当前图 OCR 复验命中别名 → 违规（确定）；toast「已补充为规则「疯抢」的别名，已启用规则「疯抢」；…已命中 +1 处，判定更新为「违规」」 | PASS |
| B6-ocr | INFO：Tesseract 对自造图「抢购潮来袭」误读为「抢购蛮来效」，且该行置信度偏低 | INFO |
| B6 | AI finding 指向**启用中**的真实规则 builtin-13：命中卡片按钮为「完善规则（加别名）」、term 显示规则词「疯抢」；点击 → 弹窗默认补充模式（term=AI 原文、提示已启用）；确认后 builtin-13 别名追加该写法（`[quoteB5, quoteB6]`）、总数不变（143）；当前图 OCR 命中新别名；因 OCR 行置信度 <55，按匹配引擎契约命中只判「疑似（低置信度）」，状态（suspected）与 toast（「判定更新为「疑似」」）与之一致；卡片无沉淀按钮 | PASS |
| B6-ocr（第 2 条） | INFO：上述低置信度分支记录（确定→违规 / 低置信度→疑似 两支互斥校验） | INFO |
| B7 | AI 转写命中（`origin=ai`）：OCR 未命中但 AI 转写「全网最低价」被本地规则复核命中 → 1 张 `origin-ai` 卡片（疑似（AI 转写）），卡片底部**无**「沉淀为规则」按钮（`.hit-sink-row` 不存在）；AI 页签「AI 未发现疑似违规」也无沉淀按钮 | PASS |
| B8 | OCR 已命中（违规）+ AI finding 同处同文本：direct 命中被吸收进 OCR 命中 → 仍 1 张卡片、origin 非 AI（确定）、补充显示 AI 判定理由 / 改写建议；该卡片无沉淀按钮；AI 页签 finding 仍提供「沉淀为规则」 | PASS |
| B9 | 弹窗打开时：全局粘贴图片不新增队列、事件未被 `preventDefault`（不劫持弹窗输入）；弹窗输入框内粘贴文本不被劫持；键盘输入正常；方向键不切图（`ruleDraft` 守卫）；取消关闭后方向键恢复切图 | PASS |
| B10 | 命中卡片为 `div[role=button][tabindex=0]`：聚焦 Enter 选中（`.hit-card.active` = 1）；切图后高亮清空；Space 也可选中 | PASS |
| B11 | INFO：AI 复核运行中（`ai.status=running`）命中卡片「沉淀为规则」按钮未禁用；实测可点并确认（已有规则 → unchanged），随后 AI 结果正常落地、无报错、规则数不变。评估：无需强制禁用（见第 6 节 P3-7） | INFO |
| B11b | 运行中触发沉淀（unchanged 路径）后：无 pageerror / console 错误、规则数不变（143）、AI 结果正常落地（回到疑似）、弹窗已关闭 | PASS |
| B12 | 弹窗在 1440×900（rect 600×575）与 1280×800 均完整在视口内、无横向 / 纵向溢出（paper / body / document scrollWidth ≤ clientWidth）；确认按钮在视口内可点 | PASS |
| B13 | 刷新后：143 条（2 条自建 + 141 条内置全部启用）；builtin-13 别名保留两次沉淀写法；两条自建规则持久化（手工缝制 word/high/虚假承诺；匠心工艺 phrase/low/医疗功效） | PASS |
| B14 | B 会话全程无 pageerror / 真实 console 错误 | PASS |
| G1 | 零外网：除被 mock 拦截的 `api.deepseek.com` 外无任何外部请求 | PASS |
| G2 | 全程无 pageerror | PASS |

---

## 4. QA 独立单测（`qa/rule-sink.qa.test.ts`，134 例全 PASS）

纯函数测试，自造夹具（r-a `最*便宜` phrase、r-b `官方` 禁用含别名、r-c `虚假宣传`、r-d `疯抢` 禁用、r-e `航天级`），不依赖源码测试夹具、不读 DOM。

| describe | 例数（约） | 覆盖要点 |
| --- | --- | --- |
| `inferRuleCategory` | 17 | 精确类别名优先（含往返一致：所有 `RULE_CATEGORIES` 自映射）；关键词表顺序（绝对化→极限夸大 先于 承诺/虚假；承诺 先于 功效；加微信→诱导交易 vs 普通微信→联系方式）；3C / MFi 大小写不敏感；fallback 合法 / 非法 / 空；**子串误伤边界锁定**（见 P3-1） |
| `severityFromAiRisk` / `buildAiRuleDescription` | 11 | 红线·高→high / 中→medium / 低·灰度→low / 未知→medium；说明格式「依据【AI 识图补充 · 等级 · 类型】定性：原因」；标签映射；空白折叠；缺省段保留；未知等级 / 类型回退；300 字截断（含 … 结尾）与不截断边界 |
| `buildRuleDraftFromFinding` | 17 | 新建字段推导；pending 为副本、入参不可变；`*` → phrase；折叠 / 截断 120；ruleIds 指向启用 / 禁用 / 混合（优先启用）/ 全禁用取第一个 / 重复 id / 不存在 id / 仅 `ai-direct`；quote 归一匹配 term（含 phrase 通配与别名）；禁用 + 启用同时命中取启用；子串不匹配；空 quote；旧数据缺 ruleIds；rules 非数组 |
| `findFindingForHit` | 6 | quote 归一相同；ruleIds 交集（排除 `ai-direct`）；仅虚拟 id 不参与；多条取第一条；不检查 `ai.status`；ai 缺失 → null |
| `buildRuleDraftFromHit` | 10 | 虚拟 ai-direct 新建；真实规则 → 补充；ai* 缺失默认值（high / legal / 75 / context）；相关 finding 优先；finding.quote 包含 hit 文本；不相关 finding 回退 hit 字段；confidence NaN 回退；`*` → phrase；空原文；不可变 |
| `validateRuleDraft` | 12 | 空 / 空白 term 与 category、优先级（先 term）；自由类别；非 regex 不校验正则；`/…/` 与裸写合法；非法正则；嵌套量词回溯风险；>300 字上限与 300 字边界；超长不报错；regex 空 term 先报 term |
| `upsertRuleFromDraft · 新建` | 13 | 字段完整（`rule-` 前缀 / `source custom` / enabled / 空 aliases·exceptions）；显式说明优先、空白回退 AI 依据；term 截 120、说明截 500、别名 / 豁免截 120；归一去重保留首次原文（全半角 / 大小写 / 空白）；豁免清洗；mode / severity / category 保留；子串不合并；**新建时 aliases 与 term 不互查**（P3-2）；连续两次 unchanged |
| `upsertRuleFromDraft · 补充` | 15 | 追加别名 + 「；」追加 AI 依据、总数不变；禁用规则 → 同时启用（文案「已补充为…的别名，已启用规则…」）；别名已存在仅启用文案；别名与 term / 已有别名归一相同不新增；已含相同依据不重复；unchanged 文案；仅追加说明文案；说明截 500；空白说明直接写入；保留并复制 exceptions（新数组）；别名截 120；连续两条别名 + 第三次 unchanged；目标不存在降级新建；目标不存在但同归一合并 |
| `upsertRuleFromDraft · 新建查重 / 校验 / 幂等` | 8 | term 归一等于现有 term / 别名 / 大小写全半角 → 合并；多条命中取靠前；合并到禁用规则 → 启用；校验失败 throw 且不改入参；幂等 3 次（added + unchanged×2）；`now` 参数不影响结果 |
| `rematchItemWithRules` | 27 | 吸收 ai-direct（违规定义 / 确定 / 保留 aiReason·aiSuggestion·aiRiskLevel·aiIssue·aiRiskType / ruleIds 含新规则与 ai-direct / 保留 ai·ocr·ocrMs·humanReview / 不可变）；passed→violation；2 处命中 delta=2；phrase / regex 命中；禁用规则不命中；容错 1 字只到疑似；低置信度只疑似；未命中仍疑似 / 仍通过；**direct id 重编导致 changed=true**（P3-3）；零框 direct 不被吸收 2 卡（P3-4）；多条 direct 吸收同处 1 条；吸收并入 aiPending 等；无 ocr 原样返回同一引用；无 ocr 残留计数；humanReview confirmed / false_positive 保留；error 清空；幂等；保留 AI 转写命中同处去重 / 不同处重编 id；**规则禁用或删除后复验旧 OCR 命中被清空回落 passed**（P3-5）；rules 含 null 跳过 / undefined 抛 TypeError（P3-6）；matches 非数组不抛 |
| 链路（finding → matchAiFindings → mergeAiResults → draft → upsert → rematch） | 2 | 红线 finding 沉淀新建 → 当前图吸收 ai-direct 升违规 → 同文案再审 0 AI 直接命中；finding 指向禁用内置规则 → 补充别名 → 当前图命中确定违规 |

---

## 5. 本次 QA 过程记录（测试侧修正，非源码缺陷）

1. **单测首轮 4 例失败，均为 QA 夹具 / 断言错误**：
   - 吸收合并 `aiPending` 用例最初重写了匹配逻辑并断言 pending 合并 → 改为直接构造 simple 吸收场景，断言并入 `aiPending / aiRiskLevel / aiIssue / aiRiskType`；
   - 「规则禁用后复验」用例 OCR 文本「虚假宣传 航天级钛合金」被两条规则同时命中（ocrHitsAfter=2 ≠ 1）→ 改为「虚假宣传 正品保证」；
   - `rematchItemWithRules(item, undefined)` 实际抛 `TypeError: rules is not iterable`（`matchOcr → compileRules` 直接 `for..of`）→ 改为锁定实际行为（null 跳过 / undefined 抛错）并记 P3-6；
   - 链路用例 quote「航天级钛合金」被夹具规则 r-e「航天级」容错命中（走真实规则而非 ai-direct）→ 改用「终身换新 / 安心无忧」。
2. **E2E 首轮 4 例失败，均为 QA 断言 / 夹具问题**：
   - A3 误断言 `localStorage` 规则数为 0（实际落库的是 141 条内置）→ 改为 `count===141 && rules.every(r => r.term !== quoteA)`；
   - B5 / B6 自造图「抢疯了」「抢购潮来袭」被 Tesseract 误读为「抢病了」「抢购蛮来效」→ 用例改为**动态取 `ocr.lines[0]` 去空白作为 finding.quote**，断言与别名 / 说明 / toast 均用动态值，并各记 1 条 INFO。
3. **E2E 第二轮 1 例失败（B6）**：`quoteB6` 行置信度 <55，OCR 重匹配命中按匹配引擎契约只判「疑似（低置信度）」、状态 suspected、toast「判定更新为「疑似」」，而原断言写死「确定 / 违规」→ 改为互斥两支校验（确定→violation + toast「违规」；低置信度→suspected + toast「疑似」），并补记 INFO。第三轮 **28 PASS / 0 FAIL / 4 INFO**。
4. **B11 评估**：AI 复核运行中命中卡片的沉淀按钮未禁用，实测可安全完成（只写规则库并按当前 OCR 复验；AI 返回后 `handleAiReview` 按 `rulesRef.current` 重算），不判缺陷，列为 P3 可选优化。

---

## 6. 缺陷 / 观察项（闭环）

**P0 / P1 / P2：无。** 以下 7 条均为 P3（边界语义锁定 / 健壮性 / 可选优化），**不阻塞发布**，本次均以单测锁定实际行为并在此登记，供后续迭代取舍。

| 编号 | 类型 | 描述 | 复现 / 证据 | 建议 |
| --- | --- | --- | --- | --- |
| P3-1 | 边界语义 | `inferRuleCategory` 关键词表单字「最」「第一」做子串匹配：定性文本含这些字但不属绝对化（如「最新款」「第一时间发货」）会被归到「极限夸大」 | `qa/rule-sink.qa.test.ts`「【已知边界·子串误伤】单字关键词…」 | 仅影响弹窗默认类别，用户可改；如后续要收敛，可对单字关键词加词边界或白名单（非必须） |
| P3-2 | 边界语义 | `upsertRuleFromDraft` 新建规则时 aliases 与 term **不互相查重**（草稿里别名与 term 同值会被保留为同值别名） | 单测「【已知边界】新建时 aliases 未与 term 互相查重」 | AI 草稿不会产生同值别名（term=AI 原文、aliases 空），仅用户手填可触发；可选在 `cleanTextList` 后过滤掉与 term 同归一者 |
| P3-3 | 幂等边界 | `rematchItemWithRules` 未命中时若 direct 命中 id 不是 `hit-N` 形式，仅重编 id 也会 `changed=true`（状态不变；再次复验即 `changed=false`） | 单测「【观察】direct 的 id 不是 hit-N 时…」 | 无用户可见异常（不影响 toast 的 delta / 判定文案），仅幂等性瑕疵；可选在比较时忽略 direct id 重编 |
| P3-4 | 设计确认 | 未定位（零框）的 `ai-direct` 命中不被 OCR 命中吸收：OCR 命中 + AI 线索并存 2 张卡片 | 单测「【边界】未定位（零框）的 ai-direct 不被吸收…」 | 符合 v14「未定位线索不误吸收」契约，保留双卡提示更稳妥；仅记录 |
| P3-5 | 风险提示 | 规则被**禁用或删除**后再对图片复验，旧 OCR 命中会被整体清空、状态回落 passed（无保护 / 无「规则已变更」标记） | 单测「【关键边界】规则被移除 / 禁用后复验…」 | 当前仅沉淀确认时对当前图 rematch，且沉淀只增不删，不会触发；**若未来做「改 / 删规则后批量复验」或「禁用规则后自动重算」，需先加保护**（例如保留旧命中并标注「原规则已禁用」），否则已判违规的图会被静默降级为通过 |
| P3-6 | 健壮性 | `rematchItemWithRules(item, undefined)` 抛 `TypeError: rules is not iterable`（`matchOcr` 内 `for..of`）；rules 含 null 则跳过不抛 | 单测「rules 含 null → 跳过…；rules 为 undefined 会抛 TypeError」 | App 始终传 `rulesRef.current`（数组），不触发；可选在入口 `rules ?? []` |
| P3-7 | 可选优化 | AI 复核运行中（`ai.status=running`）命中卡片「沉淀为规则」按钮未禁用 | E2E B11 INFO（实测可打开并确认，unchanged 路径，AI 结果正常落地、无报错） | 当前行为安全（沉淀只写规则库 + 当前 OCR 复验，AI 返回后按最新规则重算）；如追求更保守可在 running 时禁用按钮 |

> 备注（非缺陷）：Tesseract 对 QA 合成文案图的误读与低置信度（B5-ocr / B6-ocr INFO）属测试夹具限制；相应地 B6 验证了「低置信度 OCR 命中只判疑似」这一既有契约，与 `matcher.ts` 的 `avgConfidence < 55` 规则一致。

---

## 7. 未覆盖 / 局限

1. **导出仅逐字段校验 JSON**：A7 断言了 JSON 的 `ruleLibrary`（total / rules 字段）与 `items[].status`；XLSX 的「规则库」工作表与 CSV 导出本次未新增断言（源码核实 `App.tsx:940 runExport(kind, itemsRef.current, rulesRef.current)` 传入的是最新 `rulesRef.current`，XLSX 规则库表由同一 `rules` 生成；v14 已覆盖 XLSX 结构）。
2. **真实模型未验证**：全部 AI 响应为 mock（零外网）；DeepSeek 真实返回对 v15 新提示词（finding 是否带 ruleIds / quote 是否为 OCR 原文）的表现需线上灰度观察。
3. **OCR 读法受合成图限制**：QA 图为 canvas 合成文案，Tesseract 存在误读 / 低置信度；未覆盖真实商品图（多字号、斜体、贴纸、水印）下的「沉淀 → 下次直接命中」体验。
4. **未测并发与多标签**：两个标签页同时沉淀 / 修改规则库（localStorage 后写覆盖）未覆盖。
5. **未测大数据量性能**：规则库 1000+ 条时 `matchOcr` / `rematchItemWithRules` 的耗时未压测（当前 141–143 条，rematch 同步完成、UI 无可感知卡顿）。
6. **regex 沉淀仅单测覆盖**：E2E 覆盖 word / phrase 两种模式的落库与命中；regex 模式的弹窗校验（非法正则 / 回溯风险）与 rematch 命中由单测覆盖，未在浏览器端到端跑通一条 regex 规则的完整闭环。
7. **未测 `pending` / 人工复核与沉淀的交叉场景 E2E**：`humanReview` 保留由单测覆盖（confirmed / false_positive 均保留），浏览器端未单独构造。
8. **未做视觉像素级比对**：截图仅用于人工抽查与证据留档（`qa/shots/60-*`~`69-*`），未做基线像素 diff。

---

## 8. 证据文件

| 文件 | 说明 |
| --- | --- |
| `qa/rule-sink.qa.test.ts` | QA 独立单测（134 例，8 个 describe + 链路），自造夹具，无源码依赖 |
| `qa/verify-rule-sink.mjs` | QA 独立 E2E（Playwright + 本机 Chrome，全 mock 零外网，28 PASS / 0 FAIL / 4 INFO） |
| `qa/verify-rule-sink-result.json` | E2E 结构化结果（`summary: {pass:28, fail:0, info:4}`；`mockAiRequestsCount: 7`、`externalRequestsCount: 0`、`pageErrors: 0`、`consoleErrors: 0`；含各用例 detail 与 `sessionA` / `sessionB` 快照） |
| `qa/logs/verify-rule-sink.log` | E2E 运行日志（逐用例 PASS/INFO 与断言详情） |
| `qa/logs/regress.log` / `qa/logs/regress.json` | `node qa/regress.mjs` 最终回归记录（dist ok、vitest 437、repro 0/4·0/3、verify.mjs 188 PASS / 0 FAIL / 6 INFO） |
| `qa/shots/60-rule-sink-suspected.png`、`60-rule-sink-dialog-new.png`、`61-rule-sink-rematched.png`、`62-rule-sink-unchanged.png`、`63-rule-sink-rules-dialog.png` | 会话 A：疑似 → 弹窗新建 → 复验违规 → 重复沉淀 unchanged → 规则库新规则 |
| `qa/shots/64-rule-sink-dialog-1440.png`、`64-rule-sink-dialog-1280.png`、`65-rule-sink-visual-not-hit.png`、`66-rule-sink-edited-rule.png`、`66-rule-sink-existing-disabled.png`、`66-rule-sink-rule-enabled.png`、`67-rule-sink-hit-alias.png`、`68-rule-sink-ai-quote-no-sink.png`、`69-rule-sink-ocr-hit-advice.png` | 会话 B：布局双视口、未命中 toast、编辑落库、禁用规则补充并启用、真实规则命中加别名、AI 转写无沉淀按钮、OCR 命中带 AI 建议 |

---

## 9. 发布建议

1. **可以发布**：v15 核心需求（一键沉淀 → 规则库 → 下次 OCR 直接命中、无需 AI）端到端通过，无 P0/P1/P2；回归全绿（工程单测 335、QA 单测 437、`verify.mjs` 188 PASS / 0 FAIL、取消竞态 0 卡死）。
2. 发布说明建议提示用户：AI 发现「OCR 未读出的表述」沉淀后，当前图不会立刻命中（toast 已明确说明「后续 OCR 读到相同表述时会自动命中」），属预期行为。
3. 后续迭代优先处理 **P3-5**（规则禁用 / 删除后的复验保护），其次 P3-2 / P3-3 / P3-6（一行级小改）；P3-1 / P3-4 / P3-7 视产品取舍，可不改。
4. 建议线上灰度时观察真实 DeepSeek 返回的 `ruleIds` 与 `quote` 质量（决定命中「补充别名」还是「新建规则」的体验），并在真实商品图集上抽样验证 OCR 读法与沉淀命中率。
