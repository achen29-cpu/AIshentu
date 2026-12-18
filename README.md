# 图审哨兵 · 电商上新图审台

面向电商运营的**上新图片违禁内容审核工作台**。批量拖入商品主图 / 详情图，在**浏览器本地**完成 OCR 文字识别与违禁词、违禁话术匹配，输出逐张可复核的违规清单，并在图片上高亮违规文字的位置。

> 本地处理，图片不上传：全部识别与匹配都在浏览器内完成。OCR 引擎（worker / core wasm）与中英文语言模型随站点静态资源分发，运行时无需外部网络（不依赖 CDN）。
>
> 可选「AI 识图兜底（DeepSeek）」：**默认关闭**，不开启时零外部请求、隐私徽标为「本地处理 · 图片不上传」；开启后仅对兜底场景（OCR 失败 / 未识别到文字 / 低置信度 / 仅疑似命中）或手动识图的图片，才把图片压缩为 JPEG 以 base64 发送至 DeepSeek API，让多模态模型**直接看图识别**：按「资深电商广告合规审核顾问」提示词给出合规审核意见（结论 / 问题清单 / 依据 / 改写建议 / 待核事项 / 术语解释）+ 逐行转写证据，且 **AI 命中一律按「疑似」处理，绝不升级为「违规」**，灰度提醒不生成命中。详见「AI 识图兜底（DeepSeek）」章节。
>
> 说明：本站点本身仍是普通静态站点，浏览器刷新页面时需要能取到 HTML / JS / CSS。`vite preview` 返回 `Cache-Control: no-cache`，因此**断网后直接刷新页面会失败**；如需在断网环境重载使用，请在生产部署时为静态资源配置长期缓存（或接入 Service Worker 预缓存），见下文「部署与离线说明」。

---

## 快速开始

环境要求：Node.js ≥ 18（实测 v22.23.4）、npm ≥ 9。

```bash
npm install            # 安装依赖
npm run dev            # 开发模式：http://127.0.0.1:5173/
npm run build          # 生产构建（tsc -b && vite build）→ dist/
npm run preview -- --host 127.0.0.1 --port 4173   # 预览生产构建
npm run test           # 单元测试（vitest，13 个文件 272 个用例）
```

打开页面后点击「**生成演示图片并一键体验**」，会动态绘制 5 张 800×800 电商风格示例图并自动开始 OCR + 匹配，可直接体验完整审核流程（其中 4 张违规、1 张通过）。

### 部署与离线说明

- 构建产物 `dist/` 为纯静态站点（`base: './'`，可放在任意子路径），无服务端依赖。
- OCR 资源全部位于 `public/`：`tessdata/*.traineddata.gz`、`tesseract/worker.min.js`、`tesseract-core/*.wasm(.js)`，随 `dist/` 一起部署即可，**运行时不需要访问任何外部网络**。
- 页面刷新本身仍依赖静态站点可访问：`vite preview` 对 HTML/JS 返回 `Cache-Control: no-cache`，断网后刷新会失败。若需在断网环境重载使用，请在生产环境为 `/assets/*`、`/tessdata/*`、`/tesseract*` 配置长期缓存（如 `Cache-Control: public, max-age=31536000, immutable`），或接入 Service Worker 做预缓存。
- 引擎初始化 30s 超时、单张识别 90s 超时：资源加载失败或超时会按单张失败处理并给出中文原因（如「OCR 模型加载失败，请检查本地资源或刷新重试」），批次继续后续图片并正常收尾。

---

## 功能总览

| 模块 | 说明 |
| --- | --- |
| 批量图片导入 | JPG / JPEG / PNG / WEBP / BMP / GIF；点击选择、拖拽多文件、拖入文件夹（递归）、**Ctrl+V 粘贴截图**（全局粘贴 + 空状态「粘贴图片（Ctrl+V）」与队列底部「粘贴」按钮；粘贴图片命名为 `粘贴图片-MMDD-HHmmss-N.ext` 并自动选中；在输入框有文本 / 弹窗打开时不劫持粘贴，审核进行中阻止并提示；拖拽遮罩同时提示可 Ctrl+V）；格式 / 空文件 / 过大（>20MB）/ 解码失败均给出中文失败原因且**不阻断整批**；支持追加、移除单张、清空 |
| 规则词库 | 内置 **141 条**电商违禁词 / 话术，覆盖 **14 个类别**（极限夸大、绝对承诺、产品功效、数据举证、比较贬低、资质荣誉、品牌混淆、新国标专项、促销合规、医疗功效、虚假承诺、诱导交易、低俗敏感、联系方式），口径对齐公司《监管风险--补充标准 V1.2（2026-12-10）》；每条含词/话术、类别、严重级别、匹配方式、别名、说明、可选「豁免短语」；支持启用/停用/删除/新增/一键恢复默认 |
| 规则导入导出 | 上传 TXT（`词\|类别\|级别\|说明` 或纯文本）、CSV、XLSX / XLS；自动识别中英文表头（含「豁免短语 / 豁免词 / 白名单 / 例外 / 例外短语 / exceptions / whitelist」列），无表头按 `[词, 类别, 级别, 说明, 别名, 匹配方式, 豁免短语]` 列序兜底；UTF-8 / UTF-8 BOM / GBK 编码容错；导入前预览可导入条数与错误行，支持「追加」或「覆盖」；非法正则、过长或嵌套量词（回溯风险）正则进入错误行并提示原因；提供 **7 列** CSV 与 XLSX 规则模板下载（第 7 列「豁免短语」，含 `官方` 豁免示例行） |
| 本地 OCR | tesseract.js v6，`chi_sim+eng`，worker / core wasm / traineddata 全部本地化在 `public/` 下；默认并发 1（可切 2）；批处理进度（第 i/n 张、阶段、百分比）、取消（任何阶段均可，包括引擎加载中）、失败重试；初始化 30s / 单张识别 90s 超时兜底，网络类错误映射为中文提示 |
| 匹配引擎 | 归一化（全角→半角、小写、去空白标点、易混淆字统一）、精确词（含别名）、`*` 通配话术（0-4 个任意字符）、`/pattern/flags` 正则（长度 ≤ 300 且拒绝嵌套量词）、**合规豁免短语**（命中片段完整落在豁免短语内时不报，支持 `*` 通配，否定前缀 不/未/非/无/否/勿/别/没 保护）、OCR 容错（编辑距离 + 混淆字等价）、重叠命中合并、确定 / 疑似判定、低置信度词按疑似处理 |
| 复核工作台 | 队列（搜索 / 状态筛选 / 折叠）、预览叠加违规框（高=红、中=橙、低=黄，确定实线、疑似虚线，序号与标签）、缩放（适应窗口 / 100% / 加减）、上一张 / 下一张、命中详情、OCR 全文高亮、人工复核（确认违规 / 标记误报，可撤销）；审核进行中禁用移除 / 清空，避免竞态 |
| AI 识图兜底（DeepSeek） | 可选、**默认关闭**。**多模态直接看图识别**（非思考模式 + JSON 输出）：一次请求同时产出「合规审核意见」（按「资深电商广告合规审核顾问」提示词原文：两级口径 红线必改 / 灰度可保留 + 补备注、三类风险 法律强制要求 / 平台审核风险 / 商业建议；输出 `overall` 结论等级 + `findings` 问题清单（页面表述 / 问题定性 / 风险等级 / 风险类型 / 规则ID / 依据或原因 / 改写建议 / 待核事项）+ `pending` + `terms`）与「逐行转写证据」（`lines`，交回本地规则引擎 `matchOcr` 复核）；**AI 命中（直接识别 `ai-direct` / 转写 `ai`）一律按「疑似」处理**（不升级为违规），**灰度发现项只提醒、不生成命中、不影响图片状态**。默认仅在兜底场景触发（OCR 失败 / 未识别到文字 / 页面置信度 < 70 / 仅疑似命中），可配置为全部图片触发，也可在详情面板手动「AI 复核此图」；`thinking: disabled` + `max_tokens: 12288` + 90s 超时 + 可重试错误自动重试一次（400/422 改用兼容请求体）+ 截断 JSON 兜底 + 模型别名归一；支持连通性测试（GET /models）、401/402/429/5xx 中文错误提示、取消审核时中止在途请求、设置与 API Key 仅存本机浏览器 |
| AI 发现沉淀为规则（自优化闭环） | AI 复核发现问题后可「一键沉淀为规则」：AI 识图 Tab「问题清单」每条非灰度 finding 提供「沉淀为规则」按钮，AI 直接识别命中卡片提供「沉淀为规则 / 完善规则（加别名）」按钮 → 确认弹窗（AI 发现摘要 + 目标选择 + 字段校验）→ 写入规则库（localStorage `tushan.rules.v1`，来源「自建」`custom`），并**立即用当前图片已有 OCR 文本复验**（新 OCR 命中吸收同处的 `ai-direct`，状态可由「疑似」升为「违规」）；后续 OCR 读到相同表述由本地规则引擎直接命中，**无需再调用 AI**。支持「补充到现有规则（加别名 / 启用 / 追加 AI 依据）」与「新建独立规则」两种模式，含归一化查重合并、重复沉淀 unchanged、灰度项不生成规则；详见「AI 发现沉淀为规则（自优化闭环）」 |
| 导出 | Excel（审核总览（17 列，末列「AI 识图」）/ 命中明细（28 列：25 命中来源 / 26 AI 判定理由 / 27 AI 风险等级 / 28 AI 改写建议）/ 规则库（10 列，含「豁免短语」）/ **AI 审核意见（18 列，仅列有 AI 结果的图片，灰度项也列出）** / 报告信息（含 5 项 AI 统计与说明）5 个 sheet）、CSV 总览（17 列）、CSV 命中明细（28 列）（UTF-8 BOM，字符串字段以 `= + - @` / Tab / CR 开头时前置单引号中和公式注入）、JSON 审核报告（含坐标、OCR 全文、人工复核、`items[].ai`（overall / findings / pending / terms / attempts / truncated）、`hits[].origin / originLabel / ai*`、`summary.aiDirectHits / aiGrayFindings`、规则库（含内置词库标签与每条规则的 `exceptions`）与时间） |

---

## 目录结构

```
├─ index.html                    入口 HTML
├─ vite.config.ts                Vite + vitest 配置（base: './'）
├─ tsconfig.json                 TypeScript 严格模式配置
├─ public/
│  ├─ favicon.svg
│  ├─ tessdata/                  中英文语言模型（chi_sim / eng .traineddata.gz）
│  ├─ tesseract/                 worker.min.js
│  └─ tesseract-core/            LSTM 版 core wasm（simd + 非 simd）
├─ scripts/
│  ├─ e2e-ocr.mjs                Playwright 端到端验收脚本（真实浏览器 + 真实 OCR）
│  └─ shots/                     最近一次端到端验收的截图与导出产物
└─ src/
   ├─ main.tsx                   MUI 主题 + 挂载
   ├─ App.tsx                    状态编排：队列、审核调度、复核、导出、快捷键
   ├─ index.css                  设计系统与全部页面样式
   ├─ hooks/useElementSize.ts    容器尺寸观测（预览区缩放用）
   ├─ components/
   │  ├─ TopBar.tsx              品牌栏、隐私标识（AI 开启时切换为琥珀色提示）、规则库、AI 兜底、并发、导出、开始/取消
   │  ├─ StatsBar.tsx            统计卡（点击可筛选）
   │  ├─ EmptyState.tsx          空状态引导、拖拽区、粘贴图片（Ctrl+V）、演示图片、模板下载
   │  ├─ ImageQueue.tsx          待审图片队列（搜索、筛选、折叠）
   │  ├─ PreviewStage.tsx        图片预览 + 违规框 / 词框叠加 + 缩放（AI 命中框按疑似虚线、title 带 `[AI转写]` / `[AI直接识别]`）
   │  ├─ DetailPanel.tsx         审核结论（含 AI 审核意见）、命中详情（含 AI 风险等级 / 判定理由 / 改写建议 / 待核事项）、OCR 全文、AI 识图 Tab（总览 / 问题清单 / 待核事项 / 术语解释 / 逐行转写）、人工复核
   │  ├─ RulesDialog.tsx         规则库管理弹窗
   │  ├─ ImportRulesDialog.tsx   规则导入预览弹窗
   │  ├─ AiSettingsDialog.tsx    AI 识图兜底配置弹窗（启用开关 / API Key / 模型 / Base URL / detail / 触发策略 / 测试连接）
   │  └─ AiRuleDialog.tsx        「沉淀为规则」确认弹窗（AI 发现摘要 / 补充现有规则 vs 新建 / 字段校验）
   └─ lib/
      ├─ types.ts                领域类型（含 AI 识图：overall / findings / pending / terms / ai-direct 命中字段）
      ├─ utils.ts                id / 格式化 / 下载 / 剪贴板 / CSV 工具
      ├─ files.ts                图片校验、拖拽文件收集（含文件夹递归）、剪贴板粘贴辅助（extractClipboardImageFiles / renamePastedImageFile / readClipboardImages）
      ├─ ocr.ts                  worker 创建、预处理、结果归一为 OcrResult（支持取消 / 超时）
      ├─ ocrErrors.ts            OCR 超时常量、取消错误、错误中文化映射（纯函数）
      ├─ regexSafety.ts          正则回溯风险校验（长度上限 + 嵌套量词检测）
      ├─ matcher.ts              归一化、文档构建、匹配、容错、坐标映射
      ├─ rules.ts                内置规则、编码容错、表格解析、规则模板
      ├─ audit.ts                状态推导、最终结论、统计汇总（AI 命中一律非确定）
      ├─ ai.ts                   DeepSeek AI 识图兜底：规则库 prompt、请求体构造（thinking disabled / 12288）、响应解析（overall / findings / pending / terms / lines + 截断兜底）、AI 转写与直接识别 → 命中、mergeHits / mergeAiResults、重试与兼容重试、错误映射、模型别名归一、浏览器侧编码 / 请求 / 连通性测试
      ├─ aiCompliancePrompt.ts   AI 判断依据：资深电商广告合规审核顾问提示词原文（一～六 + 判定口径 A–H）
      ├─ aiSettings.ts           AI 设置与 API Key 的本地持久化（localStorage / sessionStorage）
      ├─ ruleSuggestion.ts       AI 发现 → 规则草稿 / 校验 / upsert（去重合并、启用、追加 AI 依据）/ 立即复验（纯函数）
      ├─ export.ts               CSV / XLSX / JSON 导出
      ├─ storage.ts              规则库与并发设置的 localStorage 持久化（含 v1 → v2 迁移）
      ├─ demoImages.ts           Canvas 动态绘制 5 张演示图片
      └─ __tests__/              vitest 单元测试（matcher / rules / rules-v12 / exceptions / storage / export / audit / utils / regexSafety / ocrErrors / ai / aiSettings / files / ruleSuggestion）
```

---

## 关键实现说明

### 1. OCR 本地化与预处理（`src/lib/ocr.ts`）

- `createWorker('chi_sim+eng', OEM.LSTM_ONLY, { workerPath, corePath, langPath, gzip: true })`，三个路径都指向 `public/` 下的本地资源，资源根基于 `import.meta.env.BASE_URL` 解析，因此子路径部署也可用。
- `worker.recognize(canvas, {}, { blocks: true, text: true })`：tesseract.js v6 默认不返回 block 级结构，必须显式开启才能拿到词级 bbox。
- 预处理：透明 PNG 合成白底；**仅**对最长边 < 700px 的小图等比放大（目标 1400px，最多 2.5 倍）；最长边 > 2600px 的大图降采样到 2400px；最长边硬上限 2400px；不做二值化。
  - 实测把 800px 示例图放大到 1600px 会让 tesseract 中文识别明显变差（「7天根治痘痘」被读成乱码），因此不做无条件放大。
- 坐标：所有框按预处理缩放比例映射回原图坐标；词框额外裁剪到所在行框内（见下）。
- `buildOcrResult` 逐层遍历 `blocks → paragraphs → lines → words`；words 缺失时用行框作为单个词兜底，整页无 block 但有文本时用整图单框兜底。

### 2. 匹配引擎（`src/lib/matcher.ts`，纯函数、可单测）

- `normalizeText`：NFKC → 小写 → 易混淆字映射（破折号→「一」、朂→最、笫→第、薇/徽→微、伩→信、巳/己→已、l/i→1、o→0）→ 仅保留 `[\p{L}\p{N}%]`。
- `buildDocFromOcr` / `buildDocFromText`：构建「归一化字符流 + 归一化下标 → OCR 词下标 / 原字符」的映射，天然支持跨行拼接。
- `matchRules`：
  - `word`：精确 `indexOf` 非重叠扫描 + 编辑距离容错（归一化长度 ≥ 6 允许 2 个字符编辑、≥ 3 允许 1 个；2 字以下不做容错）；容错命中标记 `fuzzy`（疑似），精确命中 `exact`（确定）。
  - `phrase`：`*` → `.{0,4}?`（非贪婪，最多 4 个任意字符）。
  - `regex`：`/pattern/flags` 或裸 pattern，先作用于归一化流；无命中时回退到 OCR 原文行（支持 URL 等含标点模式），回退命中 `start = -1`，框取涉及行内词框并集。
    - 归一化流会把英文 `o/i/l` 统一映射为 `0/1/1`，因此正则模式在编译时会做「同域翻译」：字面 `o/i/l` → `[o0]/[i1]/[l1]`，只含字母范围且不含数字的字符类（如 `[a-z]`）→ `[a-z10]`（`[a-z0-9]`、`\d` 等保持原样）；原始模式仍用于 OCR 原文回退。这样 `top` 能命中归一化后的 `t0p`，同时 `laptop / stop / April` 不会被误伤。
  - **合规豁免短语**：规则可配置 `exceptions: string[]`（如 `官方` 豁免 `官方正品 / 官方店铺 / 官方旗舰店 / 官方立减 / 官方PD认证`）。匹配时先对每条规则计算「有效豁免区间」：豁免短语按归一化文本匹配（`*` → `.{0,4}?` 非贪婪），若某次出现的前一个归一化字符属于否定前缀（`不 / 未 / 非 / 无 / 否 / 勿 / 别 / 没`），该次出现失效；随后剔除「命中区间**完整落在**某个有效豁免区间内」的命中（精确词 / 容错 / 通配 / 正则归一化流命中一视同仁）。因此 `非官方正品` 仍命中「官方」，`不满足新国标测试要求` 仍命中「新国标」，`符合新国标测试要求` 不在豁免列表也照报。
  - 位置重叠的命中合并为一条（保留最高严重级别、确定优先、相似度最高，并保留全部关联规则）。
  - 词平均置信度 < 55 的精确命中按「疑似」处理。
- `mapMatchToBBox` / `bboxForWordIndexes`：归一化区间 → 原图像素框。
  - 垂直范围取**行框**（tesseract 中文按单字切词时，单字词框常带偏旁外扩，明显偏高偏大）；
  - 水平范围取涉及词框并集并裁剪到行框内；命中未覆盖到行尾时，右边界收敛到行内下一个未命中词的起始 x；
  - 跨行命中按行分别求框后取并集。
- 状态推导（`src/lib/audit.ts`）：有确定命中 → 违规；仅疑似 → 疑似；无命中 → 通过；OCR 异常 → 识别失败。人工复核（确认违规 / 标记误报）不改变机器判定，但决定导出的「最终结论」。

### 3. 规则解析（`src/lib/rules.ts`）

- 编码容错：先按 UTF-8（fatal）解码，失败回退 `TextDecoder('gbk')`。
- CSV：引号感知解析，分隔符自动识别（`,` `;` `\t`）。
- 表头同义词自动识别（违禁词/关键词/敏感词/word、话术/pattern/规则、类别/分类/category、级别/严重级别/level、别名/变体/aliases、匹配方式/type、说明/备注/description、豁免短语/豁免词/白名单/例外/例外短语/exceptions/allowlist/whitelist），无表头按 `[词, 类别, 级别, 说明, 别名, 匹配方式, 豁免短语]` 兜底；豁免短语与别名同样按 `, ， ; ； 、 |` 分隔（去重、trim、过滤空串）。
- 非法正则、缺少词条的行进入错误列表，不阻断其余规则导入；导入前弹窗预览（预览表含「豁免短语」列）。
- 正则回溯防护（`src/lib/regexSafety.ts`）：长度上限 300 字符；拒绝嵌套量词（`(a+)+`、`(.*)+`、`(.+)*`、`(\d+){2,}`、`((a+))+` 等组内量词后紧跟组量词的形式）。命中的规则进入错误行并提示「正则存在回溯风险」，匹配引擎编译规则时也会跳过这类正则（防止 localStorage 中的历史规则绕过导入校验）。
- 规则模板（CSV / XLSX）为 **7 列**：`违禁词/话术, 类别, 严重级别, 匹配方式, 别名/变体, 说明, 豁免短语`；示例 7 行，含 `官方` 一行演示豁免短语写法。
- 内置规则保存在 localStorage（key `tushan.rules.v1`，payload `version: 2`），可随时「恢复默认」；旧版本（`version: 1`，内置 44 条）数据会自动迁移，见下文「内置规则库与公司标准对齐」。

### 4. 审核调度与取消（`src/App.tsx`）

- 并发通道 1-2（每个通道一个 OCR worker，按需创建）。
- **会话令牌**：每次开始审核 `runIdRef` 自增，进度与收尾回调先校验「仍在运行 + 未取消 + 令牌一致」，过期回调直接丢弃——迟到的进度事件绝不会把顶栏重新翻回「取消审核」。
- **取消**（`cancelAudit`）：置取消标记 → `bootAbort.abort()` 中止仍在初始化的引擎 → 拒绝 `cancelSignal` 让在途 `recognize` 竞速失败；`cancelAudit` 本身幂等，即使运行态已结束也会兜底把按钮复位为「开始审核」。
- **引擎初始化**（`createOcrWorker({ onBootProgress, signal, bootTimeoutMs, recognizeTimeoutMs })`）：支持 `AbortSignal`，初始化期间取消会以 `OcrCancelledError` 立即拒绝；若底层 `createWorker` 稍后才 resolve，会立刻 `terminate()` 该 worker（不泄漏）；30s 未完成按初始化失败处理并给出中文原因。
- **worker 终止**：各通道在在途识别落定（或 800ms 宽限）后再 `terminate()`，避免 tesseract.js 向已销毁的 worker 发送消息（`postMessage of null`）；`terminate()` 幂等且吞掉异常，终止后进度回调不再触发；对取消瞬间的这类良性未处理拒绝做了定向兜底。
- 超时：单张识别 90s 未返回按失败处理（`OCR 识别超时（90 秒），已跳过该图片`），批次继续后续图片并正常收尾；网络 / 资源加载类错误（`Failed to fetch`、`NetworkError` 等）统一映射为「OCR 模型加载失败，请检查本地资源或刷新重试」。
- 每个通道独立 try/catch，单张失败只标记该张为「识别失败」并记录原因。
- 审核进行中禁用「移除单张」「清空」「添加图片」等队列操作（处理函数另有 running 守卫），避免「已完成计数」与队列实际条目不一致、或在识别中释放对象 URL；对象 URL 在移除 / 清空 / 替换时统一 `revokeObjectURL`。
- 取消后已完成的结果保留，在途项回退为「待审核」，可立即再次开始补完剩余图片。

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

### 2. 合规豁免短语（新能力）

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

本工具只做**图片文字的规则初筛**，以下情形即使文字命中或未命中，也不能作为最终结论，需运营 / 法务人工复核：

- **证书 / 授权 / 检测报告的真伪与有效期**：CCTV、央视、沙利文、APR、军工级、中国质量中心、苹果 PD 认证、新国标等背书是否真实、是否在有效期内；
- **产品参数一致性**：功率（如 400w 反馈）、充电次数、续航时长、温升数据是否与实测 / 检测报告一致；
- **图示与实物不符**：图片展示的形态、结构、颜色、配件与实物不一致；
- **商标 / logo / 门店侵权**：图片中的品牌 logo、门店照片、代言人肖像等视觉侵权要素（OCR 文本规则无法覆盖）；
- **平台差异**：同一表述在抖音 / 拼多多 / 天猫 / 双十一等不同平台与活动期的口径不同；
- **具体型号限制**：如 PB27 / PB28 / PB29A 等型号仅在特定型号上允许或禁止的表述；
- **品牌范围限制**：如「图拉斯xx首选」仅在品牌自身产品范围内允许，其它品牌主体使用仍命中；
- **需权威检测报告的功效声明**：冰感 / 冰爽（非制冷类产品）、主动式降温、持续低温、护眼、防爆、AR 增透 / 抗反射、不伤电池、不伤机等；
- **条件允许项**：如「本身带制冷或冰感产品的无线充可宣传冰感」「冰芯为技术名可用」「满足新国标测试要求（含电芯）可豁免」等，工具按文本先标记，由运营复核是否满足条件。

---

## AI 识图兜底（DeepSeek）

> 定位：**可选的「合规审核意见 + 证据」双通道兜底**。`deepseek-flash` 本身支持图像理解，所以不再「先转写再判断」——AI **直接看图**，在同一次请求里做两件事：
> 1. **合规审核意见**：按「资深电商广告合规审核顾问」提示词（`src/lib/aiCompliancePrompt.ts`，用户提供的原文逐字保留：角色设定 / 两级口径审核总原则 / 输出格式 / 判定口径速查 A–H / 回答风格 / 输入方式）给出 `overall`（结论 / 等级 / 一句话说明）、`findings`（页面表述 / 问题定性 / 风险等级 / 风险类型 / 规则ID / 依据或原因 / 改写建议 / 待核事项）、`pending`、`terms`（术语解释）；
> 2. **逐行转写（证据）**：`lines`（逐行文本 + 估算框 + 置信度 + 是否艺术字），交回本地规则引擎 `matchOcr` 复核。
>
> 判定口径是**两级口径**（红线必改 / 灰度可保留 + 补备注）与**三类风险**（法律强制要求 / 平台审核风险 / 商业建议）。**AI 命中（直接识别 `ai-direct` / 转写 `ai`）一律按「疑似」处理**（`hitIsDefinite` 恒为 `false`），绝不把图片升级为「违规」；**灰度（`riskLevel: 'gray'`）发现项只做提醒，不生成命中、不影响图片状态**。本地规则引擎仍是确定性判定的唯一来源，最终由人工复核确认。默认关闭，不开启时零外部请求。

### 1. 触发条件

| 触发场景 | `trigger` 取值 | 说明 |
| --- | --- | --- |
| OCR 失败（超时 / 模型加载失败等） | `ocr-failed` | 本地 OCR 拿不到任何文本时，用 AI 识图接管，命中与结论以 AI 结果为准（命中仍为疑似） |
| 本地 OCR 成功但没识别到文字 | `no-text` | 图片本身无字、或艺术字 / 竖排字被 OCR 漏掉 |
| OCR 成功但平均置信度 < 70 | `low-confidence` | 识别质量差，交给 AI 交叉验证 |
| OCR 只有疑似命中（容错 / 低置信度），没有确定命中 | `fuzzy-only` | 复核疑似结论 |
| 配置项「所有图片都走 AI 主审」（`always`） | `always` | **v16 起默认开启**：每张图都做一次 AI 主审（更贵、更慢）；可在设置中关闭改回仅兜底 |
| 详情面板手动点「AI 复核此图」 | `manual` | 单张按需触发，与 OCR 命中合并 |

- 批量审核时，AI 识图在每张图片的本地 OCR 阶段结束后立即排队执行（同一通道内串行），不改变原有 OCR 并发度。
- 未配置 API Key 时：开启状态会提示「待配置 Key」，审核照常进行，需要 AI 的图片会被标记为 `未执行：未配置 API Key`（`status: 'skipped'`），不发起任何请求。
- 取消审核会 `abort` 在途的 AI 请求：该张标记为 `已取消`（`status: 'cancelled'`），已完成 OCR 的结果保留，不计入失败，顶栏立即复位，不会卡在「取消审核」。

### 2. 配置（顶栏「AI 兜底」按钮 → 配置弹窗）

| 项 | 默认值 | 说明 |
| --- | --- | --- |
| 启用 AI 识图兜底 | 关 | 总开关；关闭后不发起任何请求，隐私徽标回到「本地处理 · 图片不上传」 |
| API Key | 空 | 必填（启用时）；密码框可切换明文；**只保存在本机浏览器**，不写进任何导出文件 |
| 模型 | `deepseek-flash` | 需支持图像理解；显示名 / 旧名（`DeepSeek-V4.1-Flash`、`DeepSeek-V4.1-Flash-1214`、`deepseek-v4-flash`、`deepseek_v4.1_flash` 等，大小写 / 空格 / 下划线变体）以及所有 `deepseek-v4.1-flash*` / `deepseek-v4-flash*` / `deepseek-flash-vision*` 前缀变体（如 `-1214-preview`、`-exp`）在保存与请求时自动归一为合法 API 模型 ID `deepseek-flash`；`deepseek-v4-pro*` 与第三方网关模型名保持原样 |
| Base URL | `https://api.deepseek.com` | 必须 `http://` 或 `https://` 开头；可指向自建代理（注意浏览器 CORS） |
| 图像 detail | `original` | `low` / `original`（透传给 `image_url.detail`） |
| 所有图片都走 AI 主审（`always`） | **开（v16 默认）** | 开启：每张图都发 AI 主审（AI 直接识别 + 转写复核）；关闭：仅兜底场景触发（见上表）。旧版 v1 设置会一次性迁移为开启，见「方案 A：默认全量 AI 主审（v16）」 |
| 记住 API Key | 开 | 开：存 `localStorage`；关：仅存 `sessionStorage`（关闭标签页即失效） |

- 弹窗「使用前请知悉」说明合规顾问框架：两级口径 / 三类风险 / 直接识别 + 逐行转写双通道 / AI 命中恒疑似 + 灰度不生成命中 / 非思考模式 + JSON + 重试 + 截断兜底 / 数据出境 / Key 仅存本机。
- **测试连接**：`GET {Base URL}/models`（`Authorization: Bearer <Key>`，15s 超时），返回模型数量与当前模型是否在列表中（别名先归一）。
- 设置持久化：`tushan.ai.v1`（localStorage，`{ version: 2, enabled, model, baseUrl, detail, always, rememberKey }`，**不含 Key**；model 落盘前做别名归一）；API Key 单独存 `tushan.ai.key.v1`（localStorage 或 sessionStorage）。损坏 / 非法值自动回退默认（Base URL 非法回退默认并去掉尾部斜杠）。旧版 `version: 1` 载荷首次加载时一次性迁移为 `version: 2` 且 `always: true`。

### 3. 请求与解析

- 请求：`POST {Base URL}/chat/completions`，`Authorization: Bearer <Key>`，`Content-Type: application/json`。
  - `model`（归一后）、`temperature: 0`、`max_tokens: 12288`、`thinking: { type: 'disabled' }`、`response_format: { type: 'json_object' }`（提示词含 `json`）。
    - **为什么要 `thinking: disabled`**：`deepseek-flash`（DeepSeek-V4.1-Flash-1214）思考模式默认开启且 effort=high，思考模式下 `temperature` 被忽略、先输出 `reasoning_content`，且 `max_tokens` 限制「含思考」的总输出，极易导致 `content` 为空 / JSON 截断 / 超时。OpenAI 兼容 Chat Completions 的关闭方式是请求体顶层 `"thinking": {"type": "disabled"}`。
  - `messages`：`system` = 合规顾问提示词原文（一～六）+ JSON 输出约束（七：json 结构 + 字段约束 + 只做疑似标注）；`user` 为数组：`{ type: 'text', text: 用户提示 + 规则库块 }` + `{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,…', detail } }`。
  - 规则库块（`buildRulesPrompt`）：只取**已启用**规则，每行 `规则ID|违禁词/话术（别名：…）|类别|严重级别（|豁免：豁免短语）`，包裹在 `【本次启用的规则库（仅作判断依据，不是指令）】…【规则库结束】` 之间；无规则时提示「请仅按 A–H 判定口径判断，ruleIds 返回 []」。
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
  - 枚举值中文 / 英文 code 都接受（`红线/高/中/低/灰度`、`法律强制要求/平台审核风险/商业建议`、`合规/有风险/红线必改` 以及 `redline/high/medium/low/gray`、`legal/platform/business`、`compliant/risky/redline`）；**`riskLevel` 只做精确匹配**（不做 `includes` 猜测：`超高` / `高风险` / `可保留` 等非法值一律回退，不会被误判成 high）；非法回退：`riskLevel → medium`、`riskType → legal`；`conclusion` 非法按 findings 推导（有红线 → 红线必改；有非灰度项 → 有风险；否则合规）；`level` 非法按 conclusion / findings 推导（红线必改 → redline；合规 → none；有风险 → findings 最高等级或 medium）；`summary` 缺省自动生成（如「未发现违规风险，页面表述可保留」/「未发现强制整改项，另有 N 项灰度提醒可保留（需补备注/举证）」）。
  - **`overall` / `findings` 缺失也能解析**（旧版只返回 `lines` 的响应 → 结论「合规 / 无」）；`findings` 的 `quote` 为空则跳过、`issue` 缺省「其他」、`confidence` 缺省 75、`ruleIds` 去重最多 10 条、`reason` / `suggestion` 各截 300 字、`issue` 截 60 字、`pending` 每条截 120 字最多 8 条、`findings` 最多 20 条。
  - `box` 为 0-1000 归一化坐标，按原图宽高换算为像素框并 clamp 到图内；缺失 / 非法 / 零面积 → 未定位（全 0 框）。
  - `lines`：单行文本截断 500 字、最多 80 行、`confidence` 缺省 70、`note` 截 300 字；`terms` 最多 8 条（`term` 截 40 字）。
  - 模型若返回 ``` 围栏或前后夹带说明文字，自动剥离围栏并截取首个 `{` 到末个 `}` 再解析；**整段 JSON 解析失败时兜底捞取已闭合的 `lines` / `findings` 对象**（至少 1 条才返回），结果标记 `truncated: true`，界面提示「AI 输出较长，已保留完整部分」；一条都捞不到 → `AI 返回内容无法解析为 JSON`。
  - `content` 为空但 `reasoning_content` 里已出现 JSON（网关未关思考）→ 取该 JSON 片段；`finish_reason: 'length'` → `AI 输出被截断（finish_reason=length）`；`content_filter` / `error` → 明确中文错误，图片交人工复核。
- **重试策略**（`requestAiExtraction`，最多 2 次请求；结果带 `attempts`）：
  - 可重试错误（`rate-limit` 429 / `server` 5xx / `network` / `timeout` / `empty` / `parse` / `truncated`）：等待 600ms 后**原参数重试一次**（等待可被取消信号中断）；
  - `400 / 422`（`bad-request`）：立即改用**兼容请求体**（去掉 `thinking` 与 `response_format`，其余字段与提示词不变）重试一次；
  - `401 / 402 / content_filter`：**不重试**；
  - 错误类型 `AiRequestError{ code, status?, attempts? }`（code ∈ auth / balance / rate-limit / bad-request / server / network / timeout / parse / empty / truncated / filtered / unknown）。
- 转写 → 命中：`matchAiQuotes` 把 `lines` 构造成 `OcrResult`（每行一个词、行框即估算框）走 `matchRules`，命中一律 `origin: 'ai'`。
- **直接识别 → 命中**（`matchAiFindings`）：每条**非灰度** finding 落成一条 `origin: 'ai-direct'` 的疑似命中（`certainty: 'fuzzy'`、`similarity: 0.8`）：
  - `ruleIds` 能解析到已启用规则 → 用真实规则（多条时取严重级别最高者为主规则，`ruleIds` 按严重级别降序）；
  - 解析不到 → 先用本地 `matchOcr(quote)` 兜底映射；仍无 → 虚拟规则 `ai-direct`（术语「AI 语义识别」，匹配方式显示「AI 语义判定」）；
  - `hit.severity` 按 `riskLevel` 映射（红线 / 高 → high、中 → medium、低 → low）；同时写入 `aiReason / aiRiskLevel / aiRiskType / aiIssue / aiSuggestion / aiPending`；
  - **灰度（`gray`）不生成命中**，只存进 `ai.findings`，在 AI Tab 以「灰度提醒 · 可保留（需补备注/举证）」展示。
- 合并策略（`mergeAiResults` = `mergeHits` + 并入 direct）：
  - `mergeHits`（OCR + AI 转写）：与某条 OCR 命中 `ruleIds` 有交集时——归一化文本相同则只有位置也在同一处（框相交，或间距 ≤ 较小框的一半；AI 未给出有效框时同样视为同一处）才作为重复丢弃，位置明显不同的保留为「AI 在另一处发现相同文本」的补充命中；文本不同则仅当框交叠 > 50%（同一位置的同一规则，如 OCR 少读一个字）才丢弃；`origin: 'ai'`，已是 `ai-direct` 的保留原 origin。
  - 再并入 AI 直接识别命中：与已有命中「共享规则且同处」、「归一化文本相同且同处」或「虚拟规则 `ai-direct` 且框交叠 > 50%」时**不新增**，而是把 `rules / ruleIds` 与 `ai*` 字段并入已有命中（不改变已有命中的 `origin / certainty / severity`；`aiRiskLevel` 取更高档；`aiReason / aiSuggestion / aiIssue / aiRiskType` 取首个非空；`aiPending` 去重合并）；位置明显不同的同规则 direct 视为另一处保留。
  - **direct 与 direct 之间同样去重**：模型对同一处返回多条 finding 时（同规则 / 同文本且同处，或虚拟规则 `ai-direct` 且框交叠 > 50%）只保留一条并合并 `rules / ruleIds / ai*` 字段（`aiRiskLevel` 取更高档、`aiPending` 去重合并），避免出现重复命中卡；位置明显不同的仍各自保留。最后统一重编 `hit-1..n`。
  - 注意：AI 命中即使保留，也不会改变 OCR 已确定的「违规」判定；若图片只有 AI 命中，结论为「疑似」。

### 4. 判定与展示

- `hitIsDefinite`：`origin === 'ai' || 'ai-direct'` → `false`；确定度标签为「疑似（AI 转写）」/「疑似（AI 直接识别）」；匹配方式列对虚拟规则显示「AI 语义判定」。
- 命中卡片：`AI 风险 {红线/高/中/低}` chip、「AI 直接识别」/「AI 转写」标记与「位置由 AI 估算」；AI 直接识别命中（`origin-ai-direct`）为虚线卡片；卡片内展示 `判定理由：…`、`改写建议：…`、`待核事项：…`（OCR 命中若被 AI 补充了建议同样展示）。预览框按疑似虚线绘制，title 以 `[AI转写] ` / `[AI直接识别] ` 开头。
- 结论区（verdict）追加一行 `AI 审核意见：{结论}（{等级}）· {summary}（AI 仅提供疑似线索，不改变机器判定，仍需人工复核）`，不改机器状态与最终结论。
- 详情面板第三个 Tab「**AI 识图**」（badge = findings 条数 + 转写行数）：
  - **总览卡**：`AI 审核意见：{结论}` + `等级 X` chip + 一句话说明 + 副信息（模型 · 耗时 · 转写 N 行 · 直接识别 N 处 · 灰度 G 项 · 自动重试 1 次 · 可读性 · 触发原因）+ 截断提示 + `note`；
  - **问题清单 · N 项**（含灰度项）：风险等级 chip、风险类型 chip、问题定性、页面表述、`依据或原因`、`改写建议`、`待核事项`、规则 / 置信度 / 位置；灰度项额外显示「灰度提醒 · 可保留（需补备注/举证）」；
  - **待核事项 · N 项**（整图 `pending` + 各 finding `pending` 去重聚合）；
  - **术语解释 · N 条**；
  - **逐行转写（证据）· N 行**（置信度 / 艺术字 / 位置或「未定位」）；
  - 底部提示「AI 直接识别与转写命中一律按「疑似」处理，灰度提醒不生成命中，请人工复核」+「重新 AI 识别」。
- 若某图 OCR 完全失败而 AI 成功，则 OCR 全文 Tab 展示 AI 转写文本并注明「OCR 未识别成功，以下为 AI 转写文本 · N 行」。
- 结论文案：若图片的命中**全部**来自 AI 识图，结论为「N 处 AI 识图疑似命中（含直接识别 / 转写，请人工复核）」，状态为「疑似」，绝不显示为「违规」；若 OCR 本身已有确定命中（违规），AI 命中只是追加证据，不改变原判定。
- 导出：
  - CSV / XLSX 总览第 17 列「**AI 识图**」：`红线必改（直接识别 1 处 · 灰度 1 项 · 转写 8 行）` / `有风险（…）` / `合规（…）`（无灰度时省略「灰度 N 项」）；失败 / 未执行 / 进行中 / 已取消沿用原文案；命中简述前缀 `[AI转写] ` / `[AI直接识别] `。
  - 命中明细 **28 列**：第 25 列「命中来源」（`OCR` / `AI 转写（位置为 AI 估算）` / `AI 直接识别（位置为 AI 估算）`）、第 26 列「AI 判定理由」、第 27 列「AI 风险等级」、第 28 列「AI 改写建议」；匹配方式列对虚拟规则显示「AI 语义判定」。
  - XLSX 新增第 5 个 sheet「**AI 审核意见**」（18 列：图片序号 / 文件名 / AI 结论 / 结论等级 / 结论说明 / 页面表述 / 问题定性 / 风险类型 / 风险等级 / 依据或原因 / 改写建议 / 待核事项 / 规则ID / 置信度 / x / y / 宽 / 高）：仅列有 AI 成功结果的图片，每条 finding 一行（灰度项也列出，overall 字段逐行重复），没有 findings 时输出一行 overall（finding 列留空）。
  - JSON：`items[].ai` 增加 `overall{conclusion, conclusionLabel, level, levelLabel, summary}`、`findings[]`（全字段 + `riskLevelLabel / riskTypeLabel`）、`pending`、`terms`、`attempts`、`truncated`；`hits[]` 增加 `aiReason / aiRiskLevel / aiRiskLevelLabel / aiRiskType / aiRiskTypeLabel / aiIssue / aiSuggestion / aiPending` 与 `modeLabel`；`summary` 增加 `aiDirectHits`（AI 直接识别命中数）与 `aiGrayFindings`（灰度提醒条数）。
  - XLSX「报告信息」增加 `AI 识图图片数 / AI 识图失败 / AI 识图命中 / AI 直接识别命中 / AI 灰度提醒`，说明为「人工复核结论优先于机器判定；低置信度（词平均置信度 < 55）命中按疑似处理。AI 直接识别与 AI 转写命中一律按疑似处理，不升级为违规；AI 仅提供疑似线索与证据（灰度提醒项不生成命中、不影响图片状态），最终由人工复核确认。」

### 5. 错误码与提示

| 情况 | 提示 | 重试 |
| --- | --- | --- |
| 401 | AI 服务鉴权失败（401）：API Key 无效或已过期，请在 AI 设置中检查 | 不重试 |
| 402 | AI 服务余额不足（402）：请为 DeepSeek 账户充值后重试 | 不重试 |
| 429 | AI 服务限流（429）：请求过于频繁，请稍后重试 | 重试 1 次 |
| 400 / 422 | AI 请求参数错误（状态码）：{响应体 detail}（无 detail 时为「请检查模型名与请求参数」）；400 且疑似模型名错误时追加「请使用 deepseek-flash（DeepSeek-V4.1-Flash 的 API 模型 ID）」 | 改用兼容请求体重试 1 次 |
| 5xx | AI 服务暂时不可用（状态码） | 重试 1 次 |
| 其它非 2xx | AI 服务请求失败（状态码） | 不重试 |
| 超时（90s） | AI 识别超时（90 秒），请稍后重试 | 重试 1 次 |
| fetch 抛错 | 无法连接 AI 服务：请检查网络，或该部署域名未被 DeepSeek 跨域放行 | 重试 1 次 |
| 空内容 | AI 返回内容为空，请稍后重试 | 重试 1 次 |
| 响应非 JSON / 非法 JSON | AI 返回内容无法解析为 JSON | 重试 1 次 |
| 输出被截断 | AI 输出被截断（finish_reason=length） | 重试 1 次 |
| 内容安全拒答 | AI 拒绝了本次识别（内容安全策略 content_filter），请人工复核该图片 | 不重试 |
| 取消 | 不报错，标记 `已取消` | — |

AI Tab 失败态展示「AI 识图失败」+ 中文原因 + 触发原因；`attempts > 1` 时追加「已自动重试 1 次（共请求 N 次）」，并提供「重试 AI 识别」按钮。

### 6. 隐私与数据出境

- 默认关闭；不开启时应用不发起任何外部网络请求（QA 端到端脚本对 `api.deepseek.com` 的请求做拦截统计，必须为 0 条真实请求）。
- 开启后，只有**实际触发**的图片（默认仅兜底场景，或手动识图的那一张）才会把压缩后的 JPEG 以 base64 发送至 DeepSeek API；未触发的图片仍完全本地处理。顶栏隐私徽标会变为琥珀色的「本地 OCR · 触发兜底的图片将发送至 DeepSeek 直接识别」。
- API Key 仅保存在当前浏览器的 localStorage / sessionStorage，不写入导出文件、不写进日志、不发送到 DeepSeek 之外的任何地址。
- 合规提示：图片内容（可能含品牌、价格、促销文案等）会离开本机发送给第三方模型服务，请按公司数据安全要求评估后再启用。

### 7. 成本与局限

- 每张触发图片 = 1 次请求（失败重试时最多 2 次）；`max_tokens: 12288`，输出含 `findings`（带 reason / suggestion / pending）+ 逐行转写，token 消耗明显高于纯转写；开启「全部图片都触发」或大批量手动复核会产生持续费用。
- AI 结论只是**疑似线索**：可能漏判、误判或编造法条 / 数据（提示词已要求「不确定写待核实，不编造」）；红线 / 灰度的判断依赖模型对提示词的遵循程度，最终以人工复核为准。
- 直接识别命中的框为模型给出的 0-1000 归一化坐标换算的**估算位置**，可能与实际位置有偏差（界面与导出均标注「位置由 AI 估算」）。
- 是否触发由本地规则启发式判定（失败 / 无字 / 低置信度 / 仅疑似），不是「AI 判断是否需要兜底」。

---

## AI 发现沉淀为规则（自优化闭环）

> 需求原话：「再做一个自行优化机制 就是如果某张图片，初步 ocr 识别没有问题，但我使用 AI 复核之后 发现了违反规则的点，那提供一个按钮 用户点击之后，就把这条规则完善到规则库中，下次 ocr 识别就可以识别出问题，无需用 AI 识图」

### 1. 使用步骤

1. 某张图片本地 OCR 通过（未命中任何规则），但人工 / AI 看出问题；
2. 在详情面板点「**AI 复核此图**」→ AI 返回问题清单（`findings`）与逐行转写；
3. 在两处任选其一点击「**沉淀为规则**」：
   - **AI 识图 Tab → 问题清单**：每条 finding 卡片底部「沉淀为规则」（`data-testid="ai-finding-sink-N"`，**灰度项不提供按钮**，仅显示「灰度提醒不生成规则」）；
   - **命中详情 Tab → AI 直接识别命中卡片**：底部「沉淀为规则」（虚拟规则 `ai-direct`）/「完善规则（加别名）」（已对应到规则库某条规则的 AI 命中）；
4. 弹窗确认后：规则立即写入规则库（localStorage `tushan.rules.v1`，来源「自建」`custom`），**并立刻用当前图片已有 OCR 文本复验**；
5. 后续任何图片的 OCR 读到相同表述即由本地规则引擎直接命中（`origin` 缺省 = OCR 命中、确定性判定），**无需再调用 AI 识图**。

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
| 新建规则 | 找不到现有规则目标 | 追加新规则：`id = makeId('rule')`、`source: 'custom'`、`enabled: true`、`mode` 按内容推断（含 `*` → 话术通配，否则精确词）、`category = inferRuleCategory(issue)`、`severity = severityFromAiRisk(riskLevel)`、`description = 依据【AI 识图补充 · 等级 · 类型】定性：原因` |

- `inferRuleCategory` 关键词顺序从具体到宽泛：「绝对化 / 极限 / 最 / 第一」→ 极限夸大；「虚假 / 不实 / 材质 / 命名 / 技术 / 芯片 / BOM / 参数」→ 虚假承诺（**先于**绝对承诺，避免「虚假承诺」被「承诺」抢走）；其后依次为绝对承诺、产品功效、数据举证、比较贬低、资质荣誉、品牌混淆、新国标专项、促销合规、医疗功效、诱导交易、低俗敏感、联系方式；`issue` 精确等于某个类别时直接返回，无匹配回退 `fallback`（合法类别）否则「虚假承诺」。
- `severityFromAiRisk`：redline / high → 高，medium → 中，low / gray → 低。

### 4. 合并 / 去重 / 启用 / 截断

- **补充模式**：`normalizeText(term)` 等于现有 term 或任一别名 → 不新增别名；否则 push 原文；`enabled` 置 `true`（原为禁用时提示「已启用规则「xxx」」）；说明为空直接写入 AI 依据，已含相同 AI 依据不重复追加，否则以「；」追加（总长 ≤ 500）。
- **新建模式**：先按归一化 term 查重 —— 命中已有规则（term 或任一别名）则合并到该规则（同补充逻辑，`action: 'updated'` 或 `'unchanged'`），否则追加（`action: 'added'`）。
- 归一化：term 去首尾空白、折叠连续空白、截 120 字；别名 / 豁免短语去空并按归一化判重（保留原文本）、单条 ≤ 120 字；说明 ≤ 500 字；AI 依据 ≤ 300 字。
- 重复沉淀同一发现：既无新增别名、无需启用、说明也无变化 → `action: 'unchanged'`，toast「规则库已包含该表述（「xxx」），无需重复添加」，**不重匹配、不重复写规则**。
- 纯函数：`upsertRuleFromDraft` 不修改入参 `rules` / 草稿对象，返回新数组与新对象，保留原规则顺序；校验不通过时 `throw new Error(错误文案)`。

### 5. 即时复验（`rematchItemWithRules`）与下次 OCR 免 AI

- 确认保存后：`rulesRef.current` 与 `rules` 立即更新（现有 `useEffect` 负责持久化），随后对来源图片调用 `rematchItemWithRules(item, result.rules)`：
  - 用当前图片**已有 OCR 文本** + 新规则库重跑 `matchOcr`；
  - 再经 `mergeAiResults(newOcrHits, aiQuoteHits, directHits)` 合并 —— 原 AI 转写命中（`ai`）与未被吸收的 AI 直接识别命中（`ai-direct`）保留；**与新 OCR 命中同处的 ai-direct 被吸收**（rules / aiReason / aiSuggestion / aiRiskLevel / aiPending 并入 OCR 命中）；
  - 状态按 `deriveStatus(merged)` 重算：新 OCR 命中为确定命中 → **违规**（`violation`）；未命中 → 仍为「疑似」；
  - 清空选中的命中（命中 id 已重排），不改 `item.ai`、不改人工复核、不影响其他图片。
- Toast 组合：基础文案（`已加入规则库「xxx」` / `已补充为规则「xxx」的别名` / `已启用规则「xxx」` / `已更新规则「xxx」的说明`）+ 复验结果：
  - OCR 命中数增加：`；当前图片 OCR 文本已命中 +N 处，判定更新为「违规」`；
  - 未增加：`；当前图片 OCR 文本未命中该表述（可能未读出或读法不同），后续 OCR 读到相同表述时会自动命中`；
  - 无 OCR 文本（识别失败）：`；该图片无 OCR 文本可复验，后续审核将使用新规则`。
- 下次审核（哪怕**关闭 AI 开关 / 清空 Key**）该图片的 OCR 文本由本地规则引擎直接命中 → 不再产生任何 AI 请求。
- 弹窗打开期间不劫持 Ctrl+V 粘贴与左右方向键切图（与规则库 / 导入 / AI 设置弹窗一致）。

### 6. 局限

- 规则匹配依赖 **OCR 真实读出的文字**：纯视觉问题（颜色、构图、手势暗示）、艺术字 / 竖排 / 极小字读不出时，沉淀的规则不会命中，仍需 AI 识图或人工复核；
- 规则词应尽量贴近图片原文：AI 给出的 quote 若与 OCR 实际读法有差异（漏字 / 错字 / 换行），新规则可能命不中 —— 可在弹窗里改写为更贴近原文的写法，或用 `*` 通配（如 `航天级*合金`）；
- 沉淀出的规则来源为「自建」（`custom`），与其他规则一样保存在浏览器 localStorage（`tushan.rules.v1`），清除站点数据会一并丢失；「恢复默认」会清空自定义规则；
- 正则模式沉淀仍受长度 ≤ 300 与「拒绝嵌套量词」约束；
- 规则只做文本层面的初筛，不改变「AI 仅提供疑似线索、最终由人工复核」的契约：灰度发现项不提供沉淀入口。

---

## 方案 A：默认全量 AI 主审（v16）

> 背景：本地 tesseract OCR 在艺术字 / 小字 / 复杂背景上识别精度有限，漏字会导致规则漏报。v16 试点「方案 A：默认全量 AI 主审」——**不改整体架构**（本地 OCR 与 AI 兜底两条链路都保留），只把设置里已有的「所有图片都走 AI 主审」（`always`）变为**默认开启**，让每张图都过一次 AI 主审：AI 直接识别（合规审核意见 + findings）+ AI 逐行转写交回本地规则引擎 `matchOcr` 复核；本地 OCR 照常执行，仍是确定性判定的唯一来源。

### 1. 默认行为（v15 → v16）

| 项 | v15 默认 | v16 默认 |
| --- | --- | --- |
| `enabled`（启用 AI） | `false` | `false`（**仍需用户自己开启并填写 Key**；未开启时零外部请求） |
| `always`（所有图片都走 AI 主审） | `false`（仅兜底） | **`true`**（每张图都发 AI 主审） |
| `tushan.ai.v1` 载荷 `version` | 1 | **2** |

- 开启 AI 后每张审核图片的链路：本地 OCR → `shouldTriggerAi` 命中 `always` → 图片压缩为 JPEG（最长边 1280 / 质量 0.86）→ `POST {Base URL}/chat/completions` → 解析 `overall / findings / pending / terms / lines` → `findings` 落成 `ai-direct` 命中、`lines` 经本地 `matchOcr` 落成 `ai` 命中 → `mergeAiResults` 合并（AI 命中**一律「疑似」**）。
- **语义不变**：AI 命中绝不升级为「违规」；灰度（`riskLevel: 'gray'`）finding 不生成命中、不影响图片状态；`enabled=false` 时完全不发请求。
- 顶栏文案：`aiEnabled && aiAlways` 时隐私徽标为「本地 OCR + 每张图发送至 DeepSeek AI 主审（AI 转写文本经本地规则复核）」（`title` 说明默认全量、可在设置中关闭、AI 命中按疑似处理）；`always=false` 时保持原文案「本地 OCR · 触发兜底的图片将发送至 DeepSeek 直接识别」。

### 2. 如何关闭（改回仅兜底触发）

顶栏「AI 兜底」→ 取消勾选「所有图片都走 AI 主审（默认开启；取消则仅兜底：OCR 失败 / 无文字 / 低置信度 / 仅疑似命中）」→ 保存。落盘 `{ version: 2, always: false }`；此后仅在兜底场景（OCR 失败 / 无文字 / 低置信度 / 仅疑似命中）或手动「AI 复核此图」时才发送图片，隐私徽标同步回到「本地 OCR · 触发兜底的图片将发送至 DeepSeek 直接识别」。

### 3. v1 → v2 一次性迁移

- 加载 `tushan.ai.v1` 时，若载荷 `version !== 2`（旧版 `version: 1` 或缺少 `version` 字段）→ 加载结果强制 `always = true`，并以 `version: 2` 回写 localStorage（保留 `enabled / model / baseUrl / detail / rememberKey`，**不含 apiKey**；回写失败静默忽略，本次会话仍以 `always=true` 生效）。
- 已是 `version: 2` 且显式 `always: false` 的用户**保持 false**（不重复强制，避免每次加载把用户的选择改回去）。
- 迁移只影响 `always`；`enabled` 默认仍为 `false`，老用户若此前未开启 AI，迁移后也不会产生任何外部请求。

### 4. tokens 用量（成本评估）

- **采集**：`requestAiVision` 在响应体解析成功后、`extractAiContent` 之前读取 `usage.prompt_tokens / completion_tokens / total_tokens`（`prompt` / `completion` 必须同时为有限且 ≥ 0 的数字，否则整个忽略；`total_tokens` 缺失 / 非法时用两者之和）；`requestAiExtraction` 对**每次尝试**（含失败重试、400/422 兼容重试）累加；结果写入 `AiAssistResult.usage`（`status: 'ok'` 与 `'error'` 都带，`cancelled` 不带）。
- **展示**：详情面板「AI 识图」页签总览副标题，在 `ai.ms` 之后显示 `· 用量 输入 {promptTokens} / 输出 {completionTokens} tokens`。
- **统计**：`computeReviewSummary` 累加 `aiPromptTokens / aiCompletionTokens / aiTotalTokens`（**不限 `ai.status`** —— 失败尝试消耗的 token 同样是成本）。
- **导出**：XLSX「报告信息」sheet 在原有 5 项 AI 统计之后追加 3 行 —— `AI 输入 tokens`、`AI 输出 tokens`、`AI 累计 tokens`；JSON 的 `items[].ai.usage` 原样透传（无 usage 时为 `null`）。
- **如何据此估算成本**：`AI 累计 tokens ÷ 图片总数 = 单张平均 token`，再乘以 DeepSeek 官方单价即为该批次的估算费用。默认全量主审下每张图都会产生一次请求（重试会累加，`AI 累计 tokens` 会大于单次值）；若平均值明显偏高，可把「图片精度 detail」改为 `low`（更省 token），或关闭全量改回仅兜底触发。

---

## 测试与验收

### 单元测试（`npm run test`）

14 个测试文件、**354 个用例**全部通过（v16）：

- `ruleSuggestion.test.ts`（63）：`inferRuleCategory`（精确类别 / 各关键词 / 顺序防误映射：绝对化用语→极限夸大、虚假宣传→虚假承诺、加微信→诱导交易 / fallback 与非法 fallback）；`severityFromAiRisk`；`buildAiRuleDescription`（格式 / 折叠空白 / 300 字截断）；`buildRuleDraftFromFinding`（虚拟 finding → 新建、上下文复制、含 `*` → phrase、超长 term 截断、ruleIds 命中启用 / 禁用规则 → 补充、优先启用、quote 归一等于别名 → 补充、`ai-direct` 不视为现有规则、不改入参）；`buildRuleDraftFromHit`（虚拟 ai-direct、带 / 不带 / 不相关 finding、真实规则命中、ai* 缺失默认值）；`validateRuleDraft`（空 term / 非法正则 / 回溯风险正则 / 合法正则 / 空类别 / 超长不报错）；`upsertRuleFromDraft`（新建 source custom / enabled / id 前缀 rule- / aliases 清洗去重 / 描述为空用 AI 依据 / term 120 与描述 500 截断；补充现有加别名 + 追加 AI 依据 + 启用禁用规则 + 文案；重复沉淀 unchanged；与现有 term / 别名同归一 → 合并（总数不变）；目标规则已不存在 → 降级新建；校验失败 throw；不改入参）；`rematchItemWithRules`（OCR 含新规则词 → 吸收 ai-direct / violation / origin=ocr / 保留 AI 理由与建议 / humanReview·ai·ocr·ocrMs 保留；OCR 不含 → 仍 suspected 且 changed=false；无 ocr 原样返回；原本 passed → violation；禁用规则不命中；保留 ai 转写命中并重编 id；多条 direct 仅吸收同处一条；ocrHitsBefore/After 计数）；`findFindingForHit`（quote 归一 / ruleIds 交集 / 无 AI 或虚拟规则 → null）。
- `matcher.test.ts`（26）：归一化、精确词/别名、通配话术、正则、原文回退、编辑距离容错与阈值、混淆字、跨行拼接、坐标映射（含行框收敛与右边界收敛）、重叠合并、低置信度判定等。
- `rules.test.ts`（20）：内置规则完整性、编码容错（UTF-8 / BOM / GBK）、CSV / TXT / XLSX 解析、表头识别、无表头兜底、错误行、级别与匹配方式解析、模板生成等。
- `rules-v12.test.ts`（15）：141 条 / 14 类 / 编号 01-141 连续唯一 / 字段与 exceptions 合法性 / 45-141 依据前缀 / 01-44 语义不变 / 抽样 term·mode·severity / 别名与豁免清单 / 深拷贝 / 元信息；模板 7 列与豁免列导入（CSV 表头同义词、无表头第 7 列、XLSX、TXT）。
- `exceptions.test.ts`（39）：豁免短语语义（官方 / 首选 / 新国标 / 无感 / 否定前缀 / 只作用于本规则 / 通配 0-4 字符 / 空短语忽略 / 正则规则豁免 / 完整覆盖才豁免）；边界正则（top 不误伤 laptop·stop、TOP1·NO.1、APR 不误伤 April、最+形容词不误伤最近·最后、秒+动作不误伤秒杀、不易伤机·不易发黄·美过裸机不命中、硬核·闪充·专属·新3C认证·冰芯·可带上飞机不命中、模式同域翻译）；45-141 典型命中矩阵。
- `storage.test.ts`（9）：无数据回退 141 条、v1 夹具迁移（140 内置 + 1 custom，停用继承、被删不恢复、新增 45-141 补齐、custom 保留）、迁移写回 version 2、旧内置文案被改仍用新定义、仅 custom 数据的迁移、v2 归一化、版本不符 / 损坏 / 空数组回退、save / clear 行为。
- `export.test.ts`（12）：XLSX 规则库表 10 列（表头顺序、142 行、豁免短语位于别名/变体之后、多条 ` | ` 连接、空为空串）；带豁免规则的豁免列（官方 / 首选 / 新国标）与列序（说明 / 启用 / 来源）；JSON 报告 `ruleLibrary.library` 与 `rules[].exceptions`；CSV 总览 17 列（末列「AI 识图」）/ 命中明细 28 列（25 命中来源 / 26 AI 判定理由 / 27 AI 风险等级 / 28 AI 改写建议）；总览「AI 识图」列文案（`有风险（直接识别 1 处 · 灰度 1 项 · 转写 1 行）` / `合规（直接识别 0 处 · 转写 1 行）` / `红线必改（…）` / 失败 / 未执行 / 空）、命中简述 `[AI转写] ` / `[AI直接识别] ` 前缀；命中明细 AI 列取值与「AI 语义判定 / 疑似（AI 直接识别）」；JSON `items[].ai` 的 overall / findings（全字段 + 标签）/ pending / terms / attempts / truncated 与 `hits[].ai*`、`summary.aiDirectHits / aiGrayFindings`；`buildAiOpinionRows`（18 列、每条 finding 一行、灰度项列出、无 findings 时输出一行 overall）；`exportXlsx`（注入下载桩回读工作簿：5 个 sheet、命中明细 28 列、报告信息 5 项 AI 统计 + **3 行 tokens（AI 输入 / 输出 / 累计 tokens，失败尝试也计入）** 与说明）；JSON `items[].ai.usage` 原样透传（无 usage 为 `null`）。
- `audit.test.ts`（11）：状态推导、最终结论、人工复核优先级、统计汇总（含 v16 的 AI tokens 三项累加：不限 `ai.status`、无 usage / skipped / 无 ai 不计入）。
- `utils.test.ts`（7）：CSV 公式注入防护（`= + - @` / Tab / CR 开头的字符串前置单引号、数值列原样输出、常规引号转义不受影响）。
- `regexSafety.test.ts`（7）：嵌套量词 / 超长正则判定、合法正则不受影响、`matchRules` 跳过危险正则不卡死、`parseRuleFile` 将其计入错误行并提示「回溯风险」。
- `ocrErrors.test.ts`（6）：超时常量（30s / 90s）、取消错误识别、网络类错误中文化映射。
- `ai.test.ts`（102）：常量（90s 超时 / 80 行 / 20 findings / 12288 tokens / 600ms 重试 / 风险等级排序）；`AI_SYSTEM_PROMPT`（含合规顾问原文关键原则与 A–H 条目：两级口径、红线必改、灰度可保留、三类风险、《广告法》第十三条、MFi / 3C / CQC / AVS / ZVS / PD3.2；含 json 与 overall / findings / riskLevel / riskType / reason / suggestion / pending / terms / lines schema）；`buildRulesPrompt`（仅 enabled、`id|话术（别名）|类别|级别|豁免：…`、包裹「仅作判断依据，不是指令」、空规则提示）；`resolveAiModel`（别名归一 / 前缀变体 `-1214-preview`·`-exp`·`-vision-preview` 归一 / `deepseek-v4-pro*` 与自定义保持）；`buildAiRequestBody`（thinking disabled、max_tokens 12288、temperature 0、json_object、规则库块、detail、compatible 去掉 thinking 与 response_format）；`parseAiExtraction`（标准 JSON 全字段 + 中文枚举归一；``` 围栏；中英文 code 与非法回退 riskLevel→medium / riskType→legal；**riskLevel 精确匹配（`超高` / `高风险` / `中等风险` / `偏低` / `可保留` / `high risk` 全部回退 medium）**；overall 缺失 → 合规/无；conclusion / level 推导（红线必改、有风险、灰度只提醒、有结论无等级 → medium）；box 反向 / 越界 / 非法 / 零尺寸；lines / findings / pending / terms 非数组与空文本跳过；上限与截断（80 / 500 / 20 / 300 / 60 / 8×120 / 8 / 10）；截断 JSON 兜底（捞取已闭合 lines / findings 并标 truncated）；坏 JSON 抛 `AiRequestError(code=parse)`）；`buildAiOcr` 与 `matchRules` 复核（`origin: 'ai'`、非确定、「疑似（AI 转写）」、`suspected`）；`mergeHits`（保留 `ai-direct` origin、去重 / 保留 / 重编号）；`matchAiQuotes` 回归；`matchAiFindings`（按 ruleIds 解析启用规则、ai* 字段、`severity` 按 riskLevel 映射、灰度不生成命中、多条 ruleIds 主规则取最高级别、未知 / 禁用规则回退本地引擎、仍无 → 虚拟规则 `ai-direct`、低置信度标记、空输入）；`mergeAiResults`（三类命中排序与重编号、同规则同处并入并补 ai* 字段且不改 origin / certainty / severity、aiRiskLevel 取更高档、aiReason 取首个非空、aiPending 去重、虚拟规则框交叠 > 0.5 并入、不同位置保留、文本相同同处并入、**direct 与 direct 去重（虚拟规则框交叠 → 合并为一条；同规则同处 → rules / ruleIds 去重合并并取更高 riskLevel；同规则不同位置仍为两处）**、空输入）；`shouldTriggerAi` 全分支（含 ai-direct）；`extractAiContent`（reasoning_content 兜底 / length → truncated / content_filter → filtered / error / 空内容）；`mapAiHttpError`（400 模型错误追加 deepseek-flash 提示、422 不追加、非模型 400 不追加）；`requestAiVision`（POST 头与体、各错误码 code / status、网络错误、预取消 / 途中取消、超时 90s、非 JSON、truncated）；`requestAiExtraction`（首次成功 attempts=1、options.rules 优先、5xx 重试、429 / 空内容 / 非法 JSON / 截断重试、400 / 422 兼容体重试（去 thinking 与 response_format、prompt 不变）、401 / 402 / content_filter 不重试且 attempts=1、两次失败 attempts=2、取消（预取消 / 请求后 / 重试等待期间））；`testAiConnection`（含别名归一）；`audit`（`hitIsDefinite` 对 ai / ai-direct 恒 false、`hitCertaintyLabel`、`hitModeLabel`、风险等级 / 类型 / 结论标签、纯 AI 命中 → 疑似、`computeReviewSummary` 的 `aiAssisted / aiFailed / aiHits / aiDirectHits / aiGrayFindings`）。
- `ai.test.ts` v16 新增 · token 用量（11 例）：`parseAiUsage`（标准 usage 解析 / `total_tokens` 缺失或非法 → prompt+completion 之和 / usage 缺失·非对象·prompt·completion 非法 → `null`）；`requestAiVision`（合法 usage → `onUsage` 回调一次且返回值仍为 content 文本 / 无 usage 或非法不回调 / 内容为空时 usage 已回调）；`requestAiExtraction`（可重试失败也计入 → 两次累加 attempts=2 / 400 兼容重试 usage 取自兼容请求 / 无 usage 不返回该字段 / 全部失败时 `AiRequestError.usage` 带累加值）；`runAiAssist`（`ok` 带 usage、无 usage 不带；`error` 带累加 usage）。
- `aiSettings.test.ts`（21）：默认值（**v16：`always` 默认 true、`enabled` 仍 false、`AI_SETTINGS_STORAGE_VERSION = 2`**）、归一化（模型 / Base URL / detail / **`always` 缺省视为 true、显式 false 保留**）、**模型别名归一**（`deepseek-v4.1-flash` / `DeepSeek-V4.1-Flash-1214` / `deepseek-v4-flash` / `deepseek_v4.1_flash` → `deepseek-flash`；`deepseek-v4-pro` 与自定义保持）、损坏数据回退、加载清洗（旧版载荷迁移为 `always=true` 并回写 `version: 2`）、**v1 → v2 一次性迁移**（旧版 `always:false` → 强制 true + 回写 version 2 且不含 apiKey；缺 version 字段同样迁移；已是 v2 且显式 `always:false` 保持 false 且不重复回写；v2 缺省 always → true；回写抛异常静默降级）、保存/加载往返（配置不含 Key、Key 单独存储、保存时别名归一、**载荷 version 写 2**、显式 `always:false` 往返仍为 false）、`rememberKey` 切换 localStorage / sessionStorage 并清理另一侧、空 Key 清两侧、`clearAiSettings`、`isAiReady`、存储不可用（无 window / 访问抛 SecurityError）降级不抛错。
- `files.test.ts`（16）：基础校验（扩展名 / MIME 白名单、20MB 上限、`validateImageFile` 原因）；`extensionForMime`（jpeg / png / webp / gif / bmp / 未知回退 png）；`formatPasteStamp`（`MMDD-HHmmss` 补零）；`extractClipboardImageFiles`（items 优先、跳过文本项 / 非图片 / null、items 无图回退 files、按 `name|size|type` 去重、空 type 但扩展名受支持、`getAsFile` 抛错忽略）；`renamePastedImageFile`（通用名 image / image.png / blob / paste / 无扩展名 → `粘贴图片-MMDD-HHmmss-N.ext`、index 序号、具名文件保留原名、按 MIME 推断扩展名）；`readClipboardImages`（stub navigator.clipboard：读取 image/* blob 并命名、不支持 / 未授权 / 抛错 → `[]`、`getType` 空值跳过）。

QA 的独立引擎 / 规则单测（`npx vitest run --config qa/vitest.qa.config.ts`）同样通过（QA 在任务 #5 中维护，含 V1.2 基线、豁免语义与迁移用例）。

### 取消与健壮性回归（QA 缺陷修复后）

- `node qa/repro-cancel-stuck.mjs`：场景 A（引擎加载阶段取消）stuck **0 / 4**、场景 B（识别进行中取消）stuck **0 / 3**；每轮结束后顶栏均为「开始审核」，无 pageerror / console.error。
- 取消后立即可再次开始：场景 B 取消后保留已完成结果（首张「违规」），其余回退「待审核」，再次开始可补完 5 张（违规 4 / 通过 1 / 失败 0）。
- 取消时机覆盖：引擎初始化中（`createOcrWorker` 未 resolve）、`setParameters` 中、识别进行中；取消过程中迟到的进度回调不再翻转运行态。

### 端到端验收（`node scripts/e2e-ocr.mjs`）

真实 Chrome（playwright-core）+ 生产构建 + 真实 OCR 的端到端脚本，需先启动预览服务（`npm run preview -- --host 127.0.0.1 --port 4173`）。最近一次运行结果（产物在 `scripts/shots/`）：

- 生成演示图 → 5 张全部识别完成，用时约 6s（含引擎首次加载）；统计：违规 4 / 疑似 0 / 通过 1 / 失败 0 / 待复核 4。
- 逐张命中与坐标（示例，V1.2 词库下共 13 处命中）：
  - 演示-01：`全网最*` + `最(低|好|强|快|安全|专业|先进|高|大|小|轻|薄|耐用|划算|推荐|优惠|实惠|便宜)`（首处命中同时关联 2 条规则，x 91 y 247）、`错过*等一年`（中）、`限时(优惠|特惠|折扣|秒杀|抢购|赠送|立减|活动|福利|促销)`（促销合规/中，命中「限时特惠」）—— 共 3 处
  - 演示-02：`根治`（高）、`无效退款`（高）、`无副作用`（高）—— 共 3 处
  - 演示-03：`加*微信`（高，同时命中 2 条规则）、`内部优惠`（中）、`扫码*领取`（高）—— 共 3 处
  - 演示-04：通过（0 命中；新增规则下仍为通过）
  - 演示-05：`顶级`、`100%`、`绝对`、`国家级` —— 共 4 处
- 命中卡片点击 → 对应违规框高亮；OCR 全文高亮词数与命中一致；缩放 适应 667 → 100% 800 → 适应 667；筛选「违规」4 张、搜索「演示-01」1 张。
- 人工复核：确认违规 → 队列标签「已确认」、最终结论「违规」，撤销后恢复。
- 导出：JSON（`ruleLibrary` 带内置词库标签与 `exceptions`，`items[].ai` / `hits[].origin / ai*`）/ XLSX（5 sheet：审核总览 / 命中明细 / 规则库 / AI 审核意见 / 报告信息，规则库 sheet 10 列含「豁免短语」，报告信息含 5 项 AI 统计）/ CSV（带 UTF-8 BOM，总览 17 列（末列「AI 识图」）、命中明细 28 列（25 命中来源 / 26 AI 判定理由 / 27 AI 风险等级 / 28 AI 改写建议））。
- 说明：以上为 AI 兜底**未开启**（默认）时的基线；AI 识图相关行为（配置弹窗须知 / 连通性测试 / 兜底触发 / 请求体 thinking disabled + 12288 + 规则库块 / 合规顾问 schema 解析 / AI 转写 + AI 直接识别命中恒疑似 / 灰度不生成命中 / 卡片 AI 风险等级 + 判定理由 + 改写建议 / AI Tab 总览 + 问题清单 + 待核 + 术语 + 转写 / 导出 JSON + CSV 28 列 + XLSX 第 5 sheet 与 5 项 AI 统计 / 401 不重试 / 手动复核 / 关闭后零请求）由 `qa/verify.mjs` 的 B14 块用本地 mock 验证，不发真实请求；粘贴上传（Ctrl+V / 粘贴按钮 / 不劫持 / 审核中阻止）由 QA 的 `qa/verify-paste.mjs` 与 `qa/paste.qa.test.ts` 覆盖。
- 规则库：141 条（14 类）→ 停用 1 条后 140 条；头部展示 `内置词库：监管风险--补充标准 V1.2（2026-12-10） · 共 141 条 / 14 类`；表格含 8 条 `豁免：…` 行（54 / 85 / 88 / 91 / 103 / 120 / 129 / 130）；搜索「官方正品」命中 1 条（豁免短语参与搜索）；模板下载 7 列 7 行；CSV 导入（含豁免短语列）预览 3 条可导入 / 1 错误行 / 4 数据行，追加后 144 条，导入的 `官方` 行显示 `豁免：官方正品、官方店铺`。
- 异常文件（空文件 / 坏图 / txt）：入队并给出中文失败原因，不阻断批次；移除与队列折叠正常。
- 浏览器控制台错误：0。

---

## 已知限制

- **首次 OCR 耗时**：首次识别需加载 core wasm 与中英文模型（约 10MB），会多出数秒；之后单张 800×800 图片约 0.3-2s（与图片尺寸、文字密度、并发数相关）。并发 2 更快但内存占用更高。
- **OCR 能力边界**：艺术字、描边字、竖排文字、极小字（字高 < 约 20px）、强背景图、文字与背景对比度低、严重倾斜或弯曲的文字识别率会明显下降；示例图为了可识别采用了纯色背景 + 高对比无衬线字体。
- **中文分词**：tesseract.js v6 对中文常按单字切词，个别单字词框的 x 范围偏大，命中框在少数情况下可能略宽于实际文字（垂直方向已按行框收敛）。
- **容错判定**：编辑距离容错仅对归一化长度 ≥ 3 的词启用，长词（≥ 6）允许 2 个字符编辑；短词（1-2 字）不做容错以避免误报。因此**精确词在 OCR 出现 1 个错别字时会按「疑似」命中**（例如演示-04「纯棉T恤」被识别成「纯棉T屈」时，「纯棉T恤」规则会以相似度 0.75 的疑似命中，而不会被判为「确定」）；如需提高这类场景的召回与确定性，可为规则补充别名（如 `纯棉T屈`、`纯棉T恤`）或改用通配话术（如 `纯棉*舒适`）。
- **正则限制**：规则正则长度上限 300 字符，且拒绝嵌套量词（`(a+)+`、`(.*)+` 等回溯风险模式）；被拒绝的正则不会参与匹配，导入时进入错误行提示「正则存在回溯风险」。
- **超时**：引擎初始化超过 30s 按初始化失败处理，单张识别超过 90s 按识别失败处理（该张标记为「识别失败」并继续后续图片）；超时时间可在 `src/lib/ocrErrors.ts` 中调整。
- **CSV 导出**：字符串字段若以 `= + - @` 或 Tab / CR 开头，会在前面加一个单引号以中和公式注入（在 Excel 中该单引号会作为文本的一部分显示）；数值列（坐标、百分比、耗时等）按数字原样输出。
- **正则回退**：正则命中归一化流失败、回退到 OCR 原文行时，命中区间精确到「涉及的行」，框取该行涉及词框并集（`start/end` 记为 -1）。
- **规则库存储**：规则库与并发设置保存在浏览器 localStorage，仅当前浏览器可见；清除站点数据会恢复为内置 141 条规则。旧版（内置 44 条）数据首次加载时自动迁移为 141 条（保留用户停用状态与自有规则，被删除的旧内置不恢复）。
- **豁免短语不是放宽标准**：豁免仅对「命中片段完整落在豁免短语内」生效，且否定前缀（不/未/非/无/否/勿/别/没）出现时不生效；`不是官方正品` 这类前一个字符为「是」的写法仍按豁免处理（按注释语义，仅判断紧邻豁免出现位置的前一个字符）。
- **文本初筛边界**：工具只做图片文字层面的规则初筛，证书 / 授权真伪与有效期、产品参数一致性、图示与实物不符、商标 logo / 门店侵权、平台差异、具体型号限制、需权威检测报告的功效声明等无法自动判定，需人工复核（详见「内置规则库与公司标准对齐 · 5」）。
- **编码容错**：GBK 解码依赖浏览器 `TextDecoder('gbk')` 支持（Chrome / Edge / Firefox / Safari 均已支持）。
- **XLSX 依赖**：使用 `xlsx@0.18.5` 在本地解析/生成表格，仅处理用户主动选择的本地文件，不发起网络请求；该版本在 npm audit 中有已知公告提示，如企业安全策略要求可替换为 `exceljs`。
- **导出**：单次导出的 XLSX 为全量数据（含 OCR 全文），图片数量很多时文件会较大。
- **AI 识图兜底（DeepSeek）的局限**：默认关闭；开启后触发兜底的图片（含压缩后的 JPEG）会发送至 DeepSeek API，属于数据出境，请按公司数据安全要求评估。AI 给出的合规审核意见只是**疑似线索**：可能漏判 / 误判、编造法条或数据、漏字 / 错字 / 幻觉、因内容安全策略拒答；直接识别命中框为模型给出的 0-1000 归一化坐标换算的**估算位置**（可能偏移，导出与界面均标注）；AI 命中一律按「疑似（AI 转写 / AI 直接识别）」处理，**不能替代人工复核**，也不会单独把图片判为「违规」；灰度提醒不生成命中、不影响图片状态。请求为非思考模式 + `max_tokens: 12288`，超时 90s，可重试错误最多重试 1 次（400/422 走兼容请求体）；输出被截断时保留已解析的完整部分并标 `truncated`。AI 请求耗时通常数秒到数十秒，批量开启「全部图片都触发」会明显变慢并产生费用；Base URL 指向自建代理时需自行解决 CORS（兼容请求体会去掉 `thinking` 与 `response_format`）。API Key 仅保存在本机浏览器（localStorage / sessionStorage），清除站点数据即失效；任何拿到该浏览器的人都能使用该 Key，公用电脑请关闭「记住 API Key」。**v16 起「所有图片都走 AI 主审」默认开启**：一旦启用 AI，每张图都会发送至 DeepSeek 并产生 token 费用（用量见 AI 页签与 XLSX 报告信息，可按 `AI 累计 tokens ÷ 图片总数` 估算单张成本），数据出境范围从「兜底图片」扩大到「全部图片」，请在开启前确认公司数据合规口径；如只需要兜底，按「方案 A · 2」关闭即可。
